package inventory

import (
	"context"

	"entgo.io/ent/dialect/sql"
	"github.com/cloudreve/Cloudreve/v4/ent"
	"github.com/cloudreve/Cloudreve/v4/ent/file"
	fc "github.com/cloudreve/Cloudreve/v4/ent/filecomment"
	"github.com/cloudreve/Cloudreve/v4/ent/predicate"
	"github.com/cloudreve/Cloudreve/v4/ent/user"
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
	items, next, err := w.resolveCandidates(ctx, size, lo.Map(rows, func(row reviewSummary, _ int) workspaceCandidate {
		return workspaceCandidate{id: row.FileID, rank: row.LastThreadAt,
			item: WorkspaceItem{OpenThreads: row.OpenThreads, LastThreadAt: row.LastThreadAt}}
	}))
	if err != nil {
		return nil, nil, err
	}
	page := &PaginationResults{PageSize: size, IsCursor: true}
	if next != nil {
		page.NextPageToken, err = w.cursor(key, next.id, next.rank)
		if err != nil {
			return nil, nil, err
		}
	}
	return items, page, nil
}
