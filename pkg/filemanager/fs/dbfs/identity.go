package dbfs

import (
	"context"
	"errors"

	"github.com/cloudreve/Cloudreve/v4/application/constants"
	"github.com/cloudreve/Cloudreve/v4/ent"
	"github.com/cloudreve/Cloudreve/v4/inventory"
	"github.com/cloudreve/Cloudreve/v4/pkg/filemanager/fs"
	"github.com/cloudreve/Cloudreve/v4/pkg/hashid"
	"github.com/cloudreve/Cloudreve/v4/pkg/serializer"
)

type expectedFilesKey struct{}

type fileLocation struct {
	system constants.FileSystemType
	root   string
	path   string
}

type fileExpectations struct {
	user string
	ids  map[fileLocation]int
}

func (e fileExpectations) location(p *fs.URI) fileLocation {
	return fileLocation{system: p.FileSystem(), root: p.ID(e.user), path: p.Path()}
}

// WithFileIDs binds optional file identities to the paths of one operation.
// IDs never select a file or authorize a path. Multiple views of one ID must
// still pass each view's authorization checks independently.
func WithFileIDs(ctx context.Context, h hashid.Encoder, paths []*fs.URI, ids []string) (context.Context, error) {
	if ids == nil {
		return ctx, nil
	}
	if len(paths) == 0 || len(paths) != len(ids) {
		return nil, serializer.NewError(serializer.CodeParamErr, "Expected one file ID per path", nil)
	}
	expected := fileExpectations{user: hashid.EncodeUserID(h, inventory.UserIDFromContext(ctx)), ids: make(map[fileLocation]int, len(ids))}
	for i, raw := range ids {
		if raw == "" || len(raw) > 100 {
			return nil, serializer.NewError(serializer.CodeParamErr, "Invalid file ID", nil)
		}
		id, err := h.Decode(raw, hashid.FileID)
		if err != nil || id < 1 {
			return nil, serializer.NewError(serializer.CodeParamErr, "Invalid file ID", nil)
		}
		loc := expected.location(paths[i])
		if prev := expected.ids[loc]; prev != 0 && prev != id {
			return nil, serializer.NewError(serializer.CodeParamErr, "Conflicting file IDs for one path", nil)
		}
		expected.ids[loc] = id
	}
	return context.WithValue(ctx, expectedFilesKey{}, expected), nil
}

func expectedFileID(ctx context.Context, p *fs.URI) int {
	expected, ok := ctx.Value(expectedFilesKey{}).(fileExpectations)
	if !ok {
		return 0
	}
	return expected.ids[expected.location(p)]
}

func checkFileID(ctx context.Context, p *fs.URI, target *File) error {
	if id := expectedFileID(ctx, p); id != 0 && (target == nil || target.ID() != id) {
		return fs.ErrFileChanged
	}
	return nil
}

// An identity-bound operation may never initialize a missing filesystem or
// turn a missing file into a request to create a new placeholder.
func (f *DBFS) mutationTarget(ctx context.Context, navigator Navigator, p *fs.URI) (*File, error) {
	if expectedFileID(ctx, p) == 0 {
		return f.getFileByPath(ctx, navigator, p)
	}
	target, err := navigator.To(ctx, p)
	if err != nil {
		var app serializer.AppError
		if errors.Is(err, ErrFsNotInitialized) || errors.As(err, &app) && app.ErrCode() == serializer.CodeParentNotExist {
			return nil, fs.ErrFileChanged
		}
		return nil, err
	}
	if target == nil {
		return nil, fs.ErrFileChanged
	}
	return target, nil
}

// refreshLockedFile also reloads the entities. A concurrent version change
// on the same file between navigation and locking must honor "previous".
func (f *DBFS) refreshLockedFile(ctx context.Context, target *File, expected int) error {
	if expected == 0 {
		return nil
	}
	if target.ID() != expected {
		return fs.ErrFileChanged
	}
	current, err := f.fileClient.GetByID(context.WithValue(ctx, inventory.LoadFileEntity{}, true), target.ID())
	if ent.IsNotFound(err) {
		return fs.ErrFileChanged
	}
	if err != nil {
		return err
	}
	if current.ID != expected || current.OwnerID != target.OwnerID() || current.Name != target.Name() ||
		current.FileChildren != target.Model.FileChildren || current.Type != target.Model.Type || current.IsSymbolic != target.Model.IsSymbolic {
		return fs.ErrFileChanged
	}
	target.Model = current
	return nil
}
