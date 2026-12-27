package dbfs

import (
	"context"
	"fmt"
	"strings"

	"github.com/cloudreve/Cloudreve/v4/application/constants"
	"github.com/cloudreve/Cloudreve/v4/inventory"
	"github.com/cloudreve/Cloudreve/v4/pkg/filemanager/fs"
	"github.com/cloudreve/Cloudreve/v4/pkg/hashid"
	"github.com/cloudreve/Cloudreve/v4/pkg/serializer"
)

type trashReceiptKey struct{}

// WithTrashReceipt subscribes to committed changes to the caller's own
// trash. The URI is the trash entry created by deletion or used for restore.
func WithTrashReceipt(ctx context.Context, receive func(id int, uri string)) context.Context {
	return context.WithValue(ctx, trashReceiptKey{}, receive)
}

func reportTrash(ctx context.Context, id int, uri string) {
	if receive, _ := ctx.Value(trashReceiptKey{}).(func(int, string)); receive != nil {
		inventory.AfterCommit(ctx, func() { receive(id, uri) })
	}
}

func (f *DBFS) personalLocation(p *fs.URI, kind constants.FileSystemType) bool {
	owner := hashid.EncodeUserID(f.hasher, f.user.ID)
	return p != nil && p.FileSystem() == kind && p.ID(owner) == owner && p.Password() == "" &&
		p.U.RawQuery == "" && p.U.Fragment == "" && strings.TrimPrefix(p.U.Path, fs.Separator) == p.PathTrimmed()
}

func (f *DBFS) originalLocation(item *File) (*fs.URI, error) {
	original, err := fs.NewUriFromString(item.Metadata()[MetadataRestoreUri])
	if err != nil || !f.personalLocation(original, constants.FileSystemMy) || len(original.Elements()) == 0 {
		return nil, fs.ErrNotSupportedAction.WithError(fmt.Errorf("invalid restore location"))
	}
	return original, nil
}

func (f *DBFS) Restore(ctx context.Context, path ...*fs.URI) error {
	return f.RestoreTo(ctx, nil, path...)
}

// RestoreTo keeps one transaction per trash entry. A missing original folder
// or name conflict on one item must not undo the others.
func (f *DBFS) RestoreTo(ctx context.Context, dst *fs.URI, paths ...*fs.URI) error {
	if inventory.IsAnonymousUser(f.user) {
		return ErrLoginRequired
	}
	if dst != nil && !f.personalLocation(dst, constants.FileSystemMy) {
		return fs.ErrNotSupportedAction.WithError(fmt.Errorf("destination must be a personal folder"))
	}

	ctx = context.WithValue(ctx, inventory.LoadFilePublicMetadata{}, true)
	ae := serializer.NewAggregateError()
	seen := make(map[string]bool, len(paths))
	for _, p := range paths {
		if !f.personalLocation(p, constants.FileSystemTrash) || len(p.Elements()) != 1 {
			ae.Add(p.String(), fs.ErrNotSupportedAction)
			continue
		}
		if seen[p.Name()] {
			continue
		}
		seen[p.Name()] = true
		navigator, err := f.getNavigator(ctx, p, NavigatorCapabilityRestore)
		if err != nil {
			ae.Add(p.String(), err)
			continue
		}
		item, err := f.getFileByPath(ctx, navigator, p)
		if err != nil {
			ae.Add(p.String(), fmt.Errorf("failed to get file: %w", err))
			continue
		}
		if item == nil || item.OwnerID() != f.user.ID || item.Name() != p.Name() || item.Model.FileChildren != 0 {
			ae.Add(p.String(), fs.ErrPathNotExist)
			continue
		}
		original, err := f.originalLocation(item)
		if err != nil {
			ae.Add(p.String(), err)
			continue
		}
		destination := dst
		if destination == nil {
			destination = original.DirUri()
		}
		if _, err := f.moveOrCopy(ctx, []*fs.URI{p}, destination, false, item); err != nil {
			if !ae.Merge(err) {
				ae.Add(p.String(), err)
			}
			continue
		}

		reportTrash(ctx, item.ID(), p.String())
	}
	return ae.Aggregate()
}
