package explorer

import (
	"errors"
	"time"
	"unicode/utf8"

	"github.com/cloudreve/Cloudreve/v4/application/constants"
	"github.com/cloudreve/Cloudreve/v4/application/dependency"
	"github.com/cloudreve/Cloudreve/v4/inventory"
	"github.com/cloudreve/Cloudreve/v4/pkg/auth"
	"github.com/cloudreve/Cloudreve/v4/pkg/filemanager/fs"
	"github.com/cloudreve/Cloudreve/v4/pkg/hashid"
	"github.com/cloudreve/Cloudreve/v4/pkg/serializer"
	"github.com/gin-gonic/gin"
)

type CommentTarget struct {
	URI    string `json:"uri" binding:"required,max=8192"`
	FileID string `json:"file_id" binding:"required,max=100"`
}

type ListCommentsService struct {
	CommentTarget
	Status   string `json:"status" binding:"omitempty,oneof=open resolved all"`
	ParentID string `json:"parent_id" binding:"max=100"`
	PageSize *int   `json:"page_size" binding:"omitempty,min=1,max=100"`
	Cursor   string `json:"next_page_token" binding:"max=512"`
}

type CreateCommentService struct {
	CommentTarget
	ParentID string `json:"parent_id" binding:"max=100"`
	Body     string `json:"body" binding:"required,max=4000"`
}

type CommentMutation struct {
	CommentTarget
	ID       string `json:"id" binding:"required,max=100"`
	Revision int64  `json:"revision" binding:"min=1"`
}

type UpdateCommentService struct {
	CommentMutation
	Body     *string `json:"body" binding:"omitempty,max=4000"`
	Resolved *bool   `json:"resolved"`
}

type CommentAuthor struct {
	ID       string `json:"id"`
	Nickname string `json:"nickname"`
	Avatar   string `json:"avatar,omitempty"`
}

type CommentResponse struct {
	ID         string         `json:"id"`
	ParentID   string         `json:"parent_id,omitempty"`
	Body       string         `json:"body"`
	Author     *CommentAuthor `json:"author"`
	CreatedAt  time.Time      `json:"created_at"`
	UpdatedAt  time.Time      `json:"updated_at"`
	Revision   int64          `json:"revision"`
	Scope      string         `json:"scope"`
	ShareID    string         `json:"share_id,omitempty"`
	ReplyCount int            `json:"reply_count"`
	Resolved   bool           `json:"resolved"`
	Deleted    bool           `json:"deleted"`
	CanEdit    bool           `json:"can_edit"`
	CanDelete  bool           `json:"can_delete"`
	CanResolve bool           `json:"can_resolve"`
	CanReply   bool           `json:"can_reply"`
}

type CommentListResponse struct {
	Comments   []CommentResponse            `json:"comments"`
	Pagination *inventory.PaginationResults `json:"pagination"`
}

type discussionRequest struct {
	target   inventory.DiscussionTarget
	comments *inventory.Discussion
	hasher   hashid.Encoder
}

func discussionError(err error) error {
	switch {
	case err == nil:
		return nil
	case errors.Is(err, inventory.ErrDiscussionDenied):
		return serializer.NewError(serializer.CodeNoPermissionErr, "Discussion unavailable", nil)
	case errors.Is(err, inventory.ErrDiscussionRequest):
		return serializer.NewError(serializer.CodeParamErr, "Invalid discussion request", nil)
	case errors.Is(err, inventory.ErrDiscussionConflict):
		return serializer.NewError(serializer.CodeConflict, "Discussion changed, refresh before retrying", nil)
	default:
		// Driver diagnostics may contain text or access credentials.
		return serializer.NewError(serializer.CodeDBError, "Discussion operation failed", nil)
	}
}

func (s *CommentTarget) resolve(c *gin.Context, id string) (*discussionRequest, int, error) {
	u := inventory.UserFromContext(c)
	if u == nil || u.ID < 1 || auth.CheckFirstParty(c) != nil {
		return nil, 0, discussionError(inventory.ErrDiscussionDenied)
	}
	d := dependency.FromContext(c)
	h := d.HashIDEncoder()
	fileID, err := h.Decode(s.FileID, hashid.FileID)
	if err != nil || fileID <= 0 {
		return nil, 0, discussionError(inventory.ErrDiscussionRequest)
	}
	var commentID int
	if id != "" {
		commentID, err = h.Decode(id, hashid.FileCommentID)
		if err != nil || commentID <= 0 {
			return nil, 0, discussionError(inventory.ErrDiscussionRequest)
		}
	}
	uri, err := fs.NewUriFromString(s.URI)
	if err != nil || !utf8.ValidString(uri.U.Path) || uri.U.RawQuery != "" || uri.U.Fragment != "" ||
		uri.U.Path != "" && uri.Path() != uri.U.Path {
		return nil, 0, discussionError(inventory.ErrDiscussionRequest)
	}
	target := inventory.DiscussionTarget{UserID: u.ID, FileID: fileID, Elements: uri.Elements()}
	switch uri.FileSystem() {
	case constants.FileSystemMy:
		if uri.Password() != "" || uri.ID("") != "" && uri.ID("") != hashid.EncodeUserID(h, u.ID) {
			return nil, 0, discussionError(inventory.ErrDiscussionDenied)
		}
	case constants.FileSystemShare:
		target.ShareID, err = h.Decode(uri.ID(""), hashid.ShareID)
		if err != nil || target.ShareID <= 0 {
			return nil, 0, discussionError(inventory.ErrDiscussionDenied)
		}
		target.Password = uri.Password()
	default:
		return nil, 0, discussionError(inventory.ErrDiscussionDenied)
	}
	return &discussionRequest{target: target, comments: inventory.NewDiscussion(d.DBClient(), h), hasher: h}, commentID, nil
}

func (d *discussionRequest) response(item *inventory.CommentResult) *CommentResponse {
	row := item.Record
	res := &CommentResponse{
		ID: hashid.EncodeFileCommentID(d.hasher, row.ID), Body: row.Body, Scope: "private",
		CreatedAt: time.UnixMicro(row.CreatedAt).UTC(), UpdatedAt: time.UnixMicro(row.UpdatedAt).UTC(),
		Revision: row.Revision, ReplyCount: row.ReplyCount, Resolved: row.Resolved, Deleted: row.Deleted,
		CanEdit: item.CanEdit, CanDelete: item.CanDelete, CanResolve: item.CanResolve, CanReply: item.CanReply,
	}
	if row.ParentID != 0 {
		res.ParentID = hashid.EncodeFileCommentID(d.hasher, row.ParentID)
	}
	if row.ShareID != 0 {
		res.Scope = "shared"
		res.ShareID = hashid.EncodeShareID(d.hasher, row.ShareID)
	}
	if author := row.Edges.Author; author != nil {
		res.Author = &CommentAuthor{ID: hashid.EncodeUserID(d.hasher, author.ID), Nickname: author.Nick, Avatar: author.Avatar}
	}
	return res
}

func (s *ListCommentsService) List(c *gin.Context) (*CommentListResponse, error) {
	d, parent, err := s.resolve(c, s.ParentID)
	if err != nil {
		return nil, err
	}
	pageSize := 30
	if s.PageSize != nil {
		pageSize = *s.PageSize
	}
	items, page, err := d.comments.List(c, d.target, inventory.CommentListArgs{ParentID: parent, Status: s.Status, PageSize: pageSize, Cursor: s.Cursor})
	if err != nil {
		return nil, discussionError(err)
	}
	response := &CommentListResponse{Comments: make([]CommentResponse, len(items)), Pagination: page}
	for i := range items {
		response.Comments[i] = *d.response(&items[i])
	}
	return response, nil
}

func (s *CreateCommentService) Create(c *gin.Context) (*CommentResponse, error) {
	d, parent, err := s.resolve(c, s.ParentID)
	if err != nil {
		return nil, err
	}
	item, err := d.comments.Create(c, d.target, s.Body, parent)
	if err != nil {
		return nil, discussionError(err)
	}
	// File activity may be readable through unrelated share links. Record
	// only a generic operation in the administrative audit stream.
	inventory.RecordActivity(c, 0, "comment_create")
	return d.response(item), nil
}

func (s *UpdateCommentService) Update(c *gin.Context) (*CommentResponse, error) {
	d, id, err := s.resolve(c, s.ID)
	if err != nil {
		return nil, err
	}
	item, err := d.comments.Update(c, d.target, id, s.Revision, s.Body, s.Resolved)
	if err != nil {
		return nil, discussionError(err)
	}
	action := "comment_edit"
	if s.Resolved != nil {
		action = "comment_resolve"
		if !*s.Resolved {
			action = "comment_reopen"
		}
	}
	inventory.RecordActivity(c, 0, action)
	return d.response(item), nil
}

func (s *CommentMutation) Delete(c *gin.Context) error {
	d, id, err := s.resolve(c, s.ID)
	if err != nil {
		return err
	}
	if err = d.comments.Delete(c, d.target, id, s.Revision); err != nil {
		return discussionError(err)
	}
	inventory.RecordActivity(c, 0, "comment_delete")
	return nil
}
