package explorer

import (
	"context"
	"errors"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/cloudreve/Cloudreve/v4/application/constants"
	"github.com/cloudreve/Cloudreve/v4/application/dependency"
	"github.com/cloudreve/Cloudreve/v4/ent"
	"github.com/cloudreve/Cloudreve/v4/inventory"
	"github.com/cloudreve/Cloudreve/v4/pkg/auth"
	"github.com/cloudreve/Cloudreve/v4/pkg/filemanager/fs"
	"github.com/cloudreve/Cloudreve/v4/pkg/filemanager/fs/dbfs"
	"github.com/cloudreve/Cloudreve/v4/pkg/hashid"
	"github.com/cloudreve/Cloudreve/v4/pkg/logging"
	"github.com/cloudreve/Cloudreve/v4/pkg/serializer"
	"github.com/cloudreve/Cloudreve/v4/pkg/util"
	"github.com/gin-gonic/gin"
)

type WorkspaceListService struct {
	View     string `form:"view" binding:"required,oneof=recent starred reviews largest versions"`
	PageSize int    `form:"page_size,default=30" binding:"min=1,max=100"`
	Cursor   string `form:"next_page_token" binding:"max=512"`
	Query    string `form:"q" binding:"max=255"`
}

type WorkspaceListResponse struct {
	Files      []FileResponse               `json:"files"`
	Pagination *inventory.PaginationResults `json:"pagination"`
}

type WorkspaceUpdateService struct {
	IDs     []string `json:"ids" binding:"required,min=1,max=100,dive,required,max=100"`
	Starred *bool    `json:"starred"`
	Opened  *bool    `json:"opened"`
}

func workspaceError(err error) error {
	switch {
	case err == nil:
		return nil
	case errors.Is(err, inventory.ErrWorkspaceRequest):
		return serializer.NewError(serializer.CodeParamErr, "Invalid workspace request", nil)
	case errors.Is(err, inventory.ErrWorkspaceUnavailable):
		return serializer.NewError(serializer.CodeFileNotFound, "File unavailable", nil)
	default:
		return serializer.NewError(serializer.CodeDBError, "Workspace operation failed", err)
	}
}

func workspaceFileResponse(ctx context.Context, user *ent.User, h hashid.Encoder, item inventory.WorkspaceItem) *FileResponse {
	response := BuildFileResponse(ctx, user, dbfs.OwnedFileSummary(user, item.OwnedFile), h, nil)
	response.Starred = util.ToPtr(item.StarredAt > 0)
	if item.StarredAt > 0 {
		response.StarredAt = util.ToPtr(time.UnixMicro(item.StarredAt).UTC())
	}
	if item.OpenedAt > 0 {
		response.OpenedAt = util.ToPtr(time.UnixMicro(item.OpenedAt).UTC())
	}
	if item.OpenThreads > 0 {
		response.OpenThreads = item.OpenThreads
		response.LastThreadAt = util.ToPtr(time.UnixMicro(item.LastThreadAt).UTC())
	}
	if item.History != nil {
		response.HistoryBytes = &item.History.Bytes
		response.HistoryCount = &item.History.Count
	}
	return response
}

func (s *WorkspaceListService) List(c *gin.Context) (*WorkspaceListResponse, error) {
	if !utf8.ValidString(s.Query) || strings.ContainsRune(s.Query, 0) {
		return nil, workspaceError(inventory.ErrWorkspaceRequest)
	}
	d := dependency.FromContext(c)
	u := inventory.UserFromContext(c)
	w := inventory.NewWorkspace(d.DBClient(), u.ID, d.HashIDEncoder())
	items, pagination, err := w.List(c, s.View, strings.TrimSpace(s.Query), s.Cursor, s.PageSize)
	if err != nil {
		return nil, workspaceError(err)
	}
	res := &WorkspaceListResponse{Files: make([]FileResponse, 0, len(items)), Pagination: pagination}
	for _, item := range items {
		res.Files = append(res.Files, *workspaceFileResponse(c, u, d.HashIDEncoder(), item))
	}
	return res, nil
}

func WorkspaceStorage(c *gin.Context) (*inventory.StorageSummary, error) {
	d := dependency.FromContext(c)
	u := inventory.UserFromContext(c)
	result, err := inventory.NewWorkspace(d.DBClient(), u.ID, d.HashIDEncoder()).Storage(c)
	return result, workspaceError(err)
}

func WorkspaceFile(c *gin.Context) (*FileResponse, error) {
	d := dependency.FromContext(c)
	u := inventory.UserFromContext(c)
	w := inventory.NewWorkspace(d.DBClient(), u.ID, d.HashIDEncoder())
	item, err := w.Get(c, hashid.FromContext(c))
	if err != nil {
		return nil, workspaceError(err)
	}
	return workspaceFileResponse(c, u, d.HashIDEncoder(), *item), nil
}

func (s *WorkspaceUpdateService) Update(c *gin.Context) error {
	if (s.Starred == nil) == (s.Opened == nil) {
		return workspaceError(inventory.ErrWorkspaceRequest)
	}
	d := dependency.FromContext(c)
	u := inventory.UserFromContext(c)
	ids := make([]int, 0, len(s.IDs))
	for _, encoded := range s.IDs {
		id, err := d.HashIDEncoder().Decode(encoded, hashid.FileID)
		if err != nil || id < 1 {
			return workspaceError(inventory.ErrWorkspaceRequest)
		}
		ids = append(ids, id)
	}
	w := inventory.NewWorkspace(d.DBClient(), u.ID, d.HashIDEncoder())
	if s.Starred != nil {
		return workspaceError(w.Update(c, ids, inventory.WorkspaceStarred, *s.Starred))
	}
	return workspaceError(w.Update(c, ids, inventory.WorkspaceRecent, *s.Opened))
}

func ClearWorkspaceRecent(c *gin.Context) error {
	d := dependency.FromContext(c)
	u := inventory.UserFromContext(c)
	return workspaceError(inventory.NewWorkspace(d.DBClient(), u.ID, d.HashIDEncoder()).ClearRecent(c))
}

// fileStarBatch augments a completed explorer response, never the underlying
// file models, navigator caches, shared links or full-text index.
type fileStar struct {
	id       int
	response *FileResponse
}

type fileStarBatch []fileStar

func (batch *fileStarBatch) add(user *ent.User, f fs.File, response *FileResponse) {
	if user == nil || user.ID <= 0 || f == nil || f.IsNil() || f.OwnerID() != user.ID ||
		f.IsSymbolic() || f.Name() == inventory.RootFolderName || f.Uri(false).FileSystem() != constants.FileSystemMy {
		return
	}
	if _, uploading := response.Metadata[dbfs.MetadataUploadSessionID]; !uploading {
		*batch = append(*batch, fileStar{f.ID(), response})
	}
}

func (batch fileStarBatch) load(ctx context.Context, user *ent.User) {
	if len(batch) == 0 || auth.CheckFirstParty(ctx) != nil {
		return
	}
	ids := make([]int, 0, len(batch))
	for _, item := range batch {
		ids = append(ids, item.id)
	}
	d := dependency.FromContext(ctx)
	stars, err := inventory.NewWorkspace(d.DBClient(), user.ID, d.HashIDEncoder()).Stars(ctx, ids)
	if err != nil {
		// In particular, an SSE response may already be in progress. Omit
		// optional star state rather than failing the main listing.
		logging.FromContext(ctx).Warning("Unable to load optional file stars")
		return
	}
	for _, item := range batch {
		item.response.Starred = util.ToPtr(stars[item.id])
	}
}

func singleFileResponse(c *gin.Context, user *ent.User, f fs.File) *FileResponse {
	response := BuildFileResponse(c, user, f, dependency.FromContext(c).HashIDEncoder(), nil)
	batch := fileStarBatch{}
	batch.add(user, f, response)
	batch.load(c, user)
	return response
}
