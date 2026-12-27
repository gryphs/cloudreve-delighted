package inventory

import (
	"context"

	"entgo.io/ent/dialect/sql"
	"github.com/cloudreve/Cloudreve/v4/ent"
	"github.com/cloudreve/Cloudreve/v4/ent/file"
	fc "github.com/cloudreve/Cloudreve/v4/ent/filecomment"
	"github.com/cloudreve/Cloudreve/v4/ent/predicate"
	"github.com/cloudreve/Cloudreve/v4/ent/user"
	we "github.com/cloudreve/Cloudreve/v4/ent/workspaceentry"
	"github.com/samber/lo"
)

type reviewSummary struct {
	FileID       int   `json:"file_id"`
	OpenThreads  int   `json:"open_threads"`
	LastThreadAt int64 `json:"last_thread_at"`
}

// Only the owner's personal path aggregates across links. Revoked or
// expired links cannot be used to open a discussion, but the owner still
// has its history on the original file. Never load authors or comment text.
func (w *Workspace) reviewCandidates(ctx context.Context, name string, afterID int, afterTime int64) ([]reviewSummary, error) {
	owned := []predicate.File{
		file.OwnerID(w.uid), file.HasOwnerWith(user.StatusEQ(user.StatusActive)),
		file.FileChildrenNotNil(), file.IsSymbolic(false),
	}
	if name != "" {
		owned = append(owned, file.NameContainsFold(name))
	}
	var rows []reviewSummary
	err := w.db.FileComment.Query().
		Where(fc.HasFileWith(owned...), fc.ParentID(0), fc.Resolved(false), fc.Or(fc.Deleted(false), fc.ReplyCountGT(0))).
		Order(func(s *sql.Selector) {
			last, id := sql.Max(s.C(fc.FieldUpdatedAt)), s.C(fc.FieldFileID)
			if afterID > 0 {
				// Filter groups, never individual topics: cutting off the newest
				// topic alone would make this same file reappear on a later page.
				s.Having(sql.Or(sql.LT(last, afterTime), sql.And(sql.EQ(last, afterTime), sql.LT(id, afterID))))
			}
			s.OrderBy(sql.Desc(last), sql.Desc(id))
		}).
		Limit(workspaceScanLimit+1).
		GroupBy(fc.FieldFileID).
		Aggregate(ent.As(ent.Count(), "open_threads"), ent.As(ent.Max(fc.FieldUpdatedAt), "last_thread_at")).
		Scan(ctx, &rows)
	return rows, err
}

func (w *Workspace) reviews(ctx context.Context, name, key string, afterID int, afterTime int64, size int) ([]WorkspaceItem, *PaginationResults, error) {
	rows, err := w.reviewCandidates(ctx, name, afterID, afterTime)
	if err != nil {
		return nil, nil, err
	}
	items := make([]WorkspaceItem, 0, size)
	page := &PaginationResults{PageSize: size, IsCursor: true}

	// Run the aggregate only once per request. Fetch current files and
	// parents for the first few batches until a visible page is full.
	var next reviewSummary
	if len(rows) > workspaceScanLimit {
		rows = rows[:workspaceScanLimit]
		next = rows[len(rows)-1]
	}
resolve:
	for _, batch := range lo.Chunk(rows, max(size+1, 64)) {
		ids := lo.Map(batch, func(row reviewSummary, _ int) int { return row.FileID })
		files, err := ResolveOwnedFiles(ctx, w.db, w.uid, ids, true)
		if err != nil {
			return nil, nil, err
		}
		for _, row := range batch {
			f, ok := files[row.FileID]
			if !ok {
				continue
			}
			if len(items) == size {
				last := items[size-1]
				next = reviewSummary{FileID: last.File.ID, LastThreadAt: last.LastThreadAt}
				break resolve
			}
			items = append(items, WorkspaceItem{OwnedFile: f, OpenThreads: row.OpenThreads, LastThreadAt: row.LastThreadAt})
		}
	}
	if next.FileID != 0 {
		page.NextPageToken, err = w.cursor(key, next.FileID, next.LastThreadAt)
		if err != nil {
			return nil, nil, err
		}
	}

	// A document can receive feedback before it has ever been opened or
	// starred. Query only the marks of the returned page for this account.
	if len(items) > 0 {
		ids := lo.Map(items, func(item WorkspaceItem, _ int) int { return item.File.ID })
		marks, err := w.db.WorkspaceEntry.Query().Where(we.UserID(w.uid), we.FileIDIn(ids...)).
			Select(we.FieldFileID, we.FieldOpenedAt, we.FieldStarredAt).All(ctx)
		if err != nil {
			return nil, nil, err
		}
		byID := lo.KeyBy(marks, func(mark *ent.WorkspaceEntry) int { return mark.FileID })
		for i := range items {
			if mark := byID[items[i].File.ID]; mark != nil {
				items[i].OpenedAt, items[i].StarredAt = mark.OpenedAt, mark.StarredAt
			}
		}
	}
	return items, page, nil
}
