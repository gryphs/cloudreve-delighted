package inventory

import (
	"context"
	"strings"
	"time"
	"unicode/utf8"

	"entgo.io/ent/dialect"
	"entgo.io/ent/dialect/sql"
	"github.com/cloudreve/Cloudreve/v4/ent"
	fc "github.com/cloudreve/Cloudreve/v4/ent/filecomment"
	"github.com/cloudreve/Cloudreve/v4/ent/user"
	"github.com/cloudreve/Cloudreve/v4/pkg/hashid"
)

type CommentListArgs struct {
	ParentID int
	Status   string
	PageSize int
	Cursor   string
}

type CommentResult struct {
	Record                                   *ent.FileComment `json:"-"`
	CanEdit, CanDelete, CanResolve, CanReply bool
}

func (s *discussionScope) result(row *ent.FileComment) CommentResult {
	author := row.AuthorID == s.userID
	topic := row.ParentID == 0
	return CommentResult{
		Record:     row,
		CanEdit:    author && !row.Deleted,
		CanDelete:  (author || s.owner) && !row.Deleted,
		CanResolve: topic && (author || s.owner),
		CanReply:   topic && !row.Resolved,
	}
}

// Owner access through a personal URI spans the file's topics. Any share URI,
// even an owner's, is restricted to that one link.
func (s *discussionScope) query() *ent.FileCommentQuery {
	q := s.db.FileComment.Query().Where(fc.FileID(s.fileID))
	if s.shareID != 0 {
		q.Where(fc.ShareID(s.shareID))
	}
	return q
}

func commentAuthor(q *ent.UserQuery) {
	q.Select(user.FieldID, user.FieldNick, user.FieldAvatar)
}

func (s *discussionScope) find(ctx context.Context, id int, write bool) (*ent.FileComment, error) {
	q := s.query().Unique(false).Where(fc.ID(id))
	if write {
		q.Where(func(sel *sql.Selector) {
			if sel.Dialect() != dialect.SQLite {
				sel.ForUpdate()
			}
		})
	} else {
		q.Where(discussionReadLock).WithAuthor(commentAuthor)
	}
	row, err := q.Only(ctx)
	if ent.IsNotFound(err) {
		return nil, ErrDiscussionDenied
	}
	return row, err
}

func (d *Discussion) List(ctx context.Context, target DiscussionTarget, args CommentListArgs) ([]CommentResult, *PaginationResults, error) {
	if args.Status == "" {
		args.Status = "open"
	}
	if args.PageSize < 1 || args.PageSize > 100 || args.ParentID < 0 || len(args.Cursor) > 512 ||
		args.Status != "open" && args.Status != "resolved" && args.Status != "all" {
		return nil, nil, ErrDiscussionRequest
	}
	page := &PaginationResults{PageSize: args.PageSize, IsCursor: true}
	var items []CommentResult
	err := d.run(ctx, target, func(ctx context.Context, s *discussionScope) error {
		replies := args.ParentID != 0
		q := s.query().Where(fc.ParentID(args.ParentID))
		if replies {
			parent, err := s.find(ctx, args.ParentID, false)
			if err != nil {
				return err
			}
			if parent.ParentID != 0 {
				return ErrDiscussionDenied
			}
			q.Where(fc.ShareID(parent.ShareID)).Order(ent.Asc(fc.FieldCreatedAt, fc.FieldID))
		} else {
			if args.Status != "all" {
				q.Where(fc.Resolved(args.Status == "resolved"))
			}
			q.Order(ent.Desc(fc.FieldCreatedAt, fc.FieldID))
		}
		key := strings.Join([]string{
			hashid.EncodeUserID(d.hasher, s.userID), hashid.EncodeFileID(d.hasher, s.fileID),
			hashid.EncodeShareID(d.hasher, s.shareID), hashid.EncodeFileCommentID(d.hasher, args.ParentID), args.Status,
		}, "/")
		if args.Cursor != "" {
			token, err := pageTokenFromString(args.Cursor, d.hasher, hashid.FileCommentID)
			if err != nil || token.String != key || token.ID < 1 || token.Time.UnixMicro() <= 0 {
				return ErrDiscussionRequest
			}
			at := token.Time.UnixMicro()
			if replies {
				q.Where(fc.Or(fc.CreatedAtGT(at), fc.And(fc.CreatedAt(at), fc.IDGT(token.ID))))
			} else {
				q.Where(fc.Or(fc.CreatedAtLT(at), fc.And(fc.CreatedAt(at), fc.IDLT(token.ID))))
			}
		}
		rows, err := q.WithAuthor(commentAuthor).Limit(args.PageSize + 1).All(ctx)
		if err != nil {
			return err
		}
		if len(rows) > args.PageSize {
			rows = rows[:args.PageSize]
			last := rows[len(rows)-1]
			at := time.UnixMicro(last.CreatedAt).UTC()
			page.NextPageToken, err = (&PageToken{ID: last.ID, Time: &at, String: key}).Encode(d.hasher, hashid.EncodeFileCommentID)
			if err != nil {
				return err
			}
		}
		items = make([]CommentResult, len(rows))
		for i, row := range rows {
			items[i] = s.result(row)
		}
		return nil
	})
	if err != nil {
		return nil, nil, err
	}
	return items, page, nil
}

func validComment(body string) bool {
	return utf8.ValidString(body) && utf8.RuneCountInString(body) <= 4000 && strings.TrimSpace(body) != "" && !strings.ContainsRune(body, 0)
}

// All changes are conditional on the revision read in the transaction, even
// when a backend cannot lock individual rows.
func changeComment(count int, err error) error {
	if err != nil {
		return err
	}
	if count != 1 {
		return ErrDiscussionConflict
	}
	return nil
}

func (s *discussionScope) change(row *ent.FileComment) *ent.FileCommentUpdate {
	return s.db.FileComment.Update().Where(fc.ID(row.ID), fc.FileID(s.fileID), fc.ShareID(row.ShareID), fc.Revision(row.Revision)).
		AddRevision(1).SetUpdatedAt(time.Now().UnixMicro())
}

func (s *discussionScope) remove(ctx context.Context, row *ent.FileComment) error {
	return changeComment(s.db.FileComment.Delete().Where(fc.ID(row.ID), fc.FileID(s.fileID), fc.ShareID(row.ShareID), fc.Revision(row.Revision)).Exec(ctx))
}

func (d *Discussion) Create(ctx context.Context, target DiscussionTarget, body string, parentID int) (*CommentResult, error) {
	if !validComment(body) || parentID < 0 {
		return nil, ErrDiscussionRequest
	}
	var result CommentResult
	err := d.run(ctx, target, func(ctx context.Context, s *discussionScope) error {
		shareID := s.shareID
		if parentID != 0 {
			parent, err := s.find(ctx, parentID, true)
			if err != nil {
				return err
			}
			if parent.ParentID != 0 {
				return ErrDiscussionDenied
			}
			if !s.result(parent).CanReply {
				return ErrDiscussionConflict
			}
			shareID = parent.ShareID
			if err = changeComment(s.change(parent).AddReplyCount(1).Save(ctx)); err != nil {
				return err
			}
		}
		now := time.Now().UnixMicro()
		row, err := s.db.FileComment.Create().SetFileID(s.fileID).SetAuthorID(s.userID).
			SetParentID(parentID).SetShareID(shareID).SetBody(body).SetCreatedAt(now).SetUpdatedAt(now).Save(ctx)
		if err != nil {
			return err
		}
		row, err = s.find(ctx, row.ID, false)
		if err != nil {
			return err
		}
		s.written, s.notification.ShareID = true, row.ShareID
		result = s.result(row)
		return nil
	})
	if err != nil {
		return nil, err
	}
	return &result, nil
}

// Lock and recheck both ends of a reply before changing its topic. A
// personal path may see many share scopes but never links them together.
func (s *discussionScope) replyParent(ctx context.Context, row *ent.FileComment) (*ent.FileComment, error) {
	parent, err := s.find(ctx, row.ParentID, true)
	if err != nil {
		return nil, err
	}
	if parent.ParentID != 0 || parent.ShareID != row.ShareID || parent.ReplyCount < 1 {
		return nil, ErrDiscussionDenied
	}
	return parent, nil
}

func (d *Discussion) Update(ctx context.Context, target DiscussionTarget, id int, revision int64, body *string, resolved *bool) (*CommentResult, error) {
	if id <= 0 || revision <= 0 || (body == nil) == (resolved == nil) || body != nil && !validComment(*body) {
		return nil, ErrDiscussionRequest
	}
	var result CommentResult
	err := d.run(ctx, target, func(ctx context.Context, s *discussionScope) error {
		row, err := s.find(ctx, id, true)
		if err != nil {
			return err
		}
		rights := s.result(row)
		if body != nil && !rights.CanEdit || resolved != nil && !rights.CanResolve {
			return ErrDiscussionDenied
		}
		if row.Revision != revision {
			return ErrDiscussionConflict
		}
		if err = changeComment(s.change(row).SetNillableBody(body).SetNillableResolved(resolved).Save(ctx)); err != nil {
			return err
		}
		if row.ParentID != 0 {
			// A reviewer who opened the thread before this edit must see the
			// revised reply before they can mark the topic as resolved.
			parent, err := s.replyParent(ctx, row)
			if err != nil {
				return err
			}
			if err = changeComment(s.change(parent).Save(ctx)); err != nil {
				return err
			}
		}
		row, err = s.find(ctx, id, false)
		if err != nil {
			return err
		}
		s.written, s.notification.ShareID = true, row.ShareID
		result = s.result(row)
		return nil
	})
	if err != nil {
		return nil, err
	}
	return &result, nil
}

func (d *Discussion) Delete(ctx context.Context, target DiscussionTarget, id int, revision int64) error {
	if id <= 0 || revision <= 0 {
		return ErrDiscussionRequest
	}
	return d.run(ctx, target, func(ctx context.Context, s *discussionScope) error {
		row, err := s.find(ctx, id, true)
		if err != nil {
			return err
		}
		s.written, s.notification.ShareID = true, row.ShareID
		if !s.result(row).CanDelete {
			return ErrDiscussionDenied
		}
		if row.Revision != revision {
			return ErrDiscussionConflict
		}
		if row.ParentID == 0 {
			if row.ReplyCount == 0 {
				return s.remove(ctx, row)
			}
			// Keep the thread and others' replies, erasing the original text.
			return changeComment(s.change(row).SetBody("").SetDeleted(true).Save(ctx))
		}
		parent, err := s.replyParent(ctx, row)
		if err != nil {
			return err
		}
		if err = s.remove(ctx, row); err != nil {
			return err
		}
		if parent.Deleted && parent.ReplyCount == 1 {
			return s.remove(ctx, parent)
		}
		return changeComment(s.change(parent).AddReplyCount(-1).Save(ctx))
	})
}
