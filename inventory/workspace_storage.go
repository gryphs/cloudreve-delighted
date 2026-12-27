package inventory

import (
	"context"
	"fmt"

	"entgo.io/ent/dialect/sql"
	"github.com/cloudreve/Cloudreve/v4/ent"
	"github.com/cloudreve/Cloudreve/v4/ent/entity"
	"github.com/cloudreve/Cloudreve/v4/ent/file"
	"github.com/cloudreve/Cloudreve/v4/ent/user"
	"github.com/cloudreve/Cloudreve/v4/inventory/types"
	"github.com/cloudreve/Cloudreve/v4/pkg/hashid"
	"github.com/samber/lo"
)

type StorageSummary struct {
	CurrentBytes   int64 `json:"current_bytes"`
	HistoryBytes   int64 `json:"history_bytes"`
	AuxiliaryBytes int64 `json:"auxiliary_bytes"`
	HistoryCount   int64 `json:"history_count"`
}

type FileHistory struct {
	Bytes int64
	Count int64
}

func (w *Workspace) accountFiles(ids ...int) *ent.FileQuery {
	q := w.db.File.Query().Unique(false).Where(file.Type(int(types.FileTypeFile)),
		file.HasOwnerWith(user.ID(w.uid), user.StatusEQ(user.StatusActive), user.DeletedAtIsNil()))
	if len(ids) > 0 {
		return q.Where(file.IDIn(ids...), lookupOwners(w.uid))
	}
	return q.Where(file.OwnerID(w.uid))
}

// Join the same live references that CalculateStorage loads with WithEntities.
// A copy counts independently, even if the same entity has a different creator.
func storageReference(s *sql.Selector) *sql.SelectTable {
	if e, ok := s.JoinedTable(entity.Table); ok {
		return e
	}
	refs, e := sql.Table(file.EntitiesTable), sql.Table(entity.Table)
	s.Join(refs).On(s.C(file.FieldID), refs.C(file.EntitiesPrimaryKey[0])).
		Join(e).On(refs.C(file.EntitiesPrimaryKey[1]), e.C(entity.FieldID)).
		Where(sql.IsNull(e.C(entity.FieldDeletedAt)))
	return e
}

func referenceBytes(s *sql.Selector) string {
	return sql.Sum(storageReference(s).C(entity.FieldSize))
}

// Storage counts all charged file references, including those in the trash.
// Never update the quota counter: it may also include pending reservations.
func (w *Workspace) Storage(ctx context.Context) (*StorageSummary, error) {
	if w.uid <= 0 {
		return nil, ErrWorkspaceRequest
	}
	const current, history, auxiliary = 1, 2, 3
	var groups []struct {
		Kind int   `json:"storage_kind"`
		Size int64 `json:"total_bytes"`
		Refs int64 `json:"total_refs"`
	}
	err := w.accountFiles().Aggregate(func(s *sql.Selector) string {
		e := storageReference(s)
		// All identifiers come from the schema and all numeric values are
		// constants. A missing primary means every version is historical.
		kind := fmt.Sprintf("CASE WHEN %s = %s THEN %d WHEN %s = %d THEN %d ELSE %d END",
			s.C(file.FieldPrimaryEntity), e.C(entity.FieldID), current,
			e.C(entity.FieldType), types.EntityTypeVersion, history, auxiliary)
		s.GroupBy(kind)
		return sql.As(kind, "storage_kind")
	}, ent.As(referenceBytes, "total_bytes"), ent.As(ent.Count(), "total_refs")).Scan(ctx, &groups)
	if err != nil {
		return nil, err
	}
	result := &StorageSummary{}
	for _, group := range groups {
		switch group.Kind {
		case current:
			result.CurrentBytes = group.Size
		case history:
			result.HistoryBytes, result.HistoryCount = group.Size, group.Refs
		case auxiliary:
			result.AuxiliaryBytes = group.Size
		}
	}
	return result, nil
}

type storageRow struct {
	ID    int   `json:"id"`
	Bytes int64 `json:"size"`
	Count int64 `json:"history_count"`
}

// Only linked, noncurrent versions contribute to the history rank. Restrict
// the aggregate to page IDs for the default (current-size) view.
func fileHistory(ctx context.Context, q *ent.FileQuery) ([]storageRow, error) {
	var rows []storageRow
	err := q.Where(func(s *sql.Selector) {
		e := storageReference(s)
		primary := s.C(file.FieldPrimaryEntity)
		s.Where(sql.EQ(e.C(entity.FieldType), int(types.EntityTypeVersion))).
			Where(sql.Or(sql.IsNull(primary), sql.ColumnsNEQ(primary, e.C(entity.FieldID))))
	}).GroupBy(file.FieldID).
		Aggregate(ent.As(referenceBytes, "size"), ent.As(ent.Count(), "history_count")).
		Scan(ctx, &rows)
	return rows, err
}

func (w *Workspace) storageCandidates(ctx context.Context, versions bool, name string, afterID int, afterBytes int64) ([]storageRow, error) {
	q := w.accountFiles().Where(file.FileChildrenNotNil(), file.IsSymbolic(false))
	if name != "" {
		q.Where(file.NameContainsFold(name))
	}
	q.Order(func(s *sql.Selector) {
		rank, id := s.C(file.FieldSize), s.C(file.FieldID)
		if versions {
			rank = referenceBytes(s)
		}
		if afterID > 0 {
			before := sql.CompositeLT([]string{rank, id}, afterBytes, afterID)
			if versions {
				// Apply the cursor to complete groups, never to individual versions.
				s.Having(before)
			} else {
				s.Where(before)
			}
		}
		s.OrderBy(sql.Desc(rank), sql.Desc(id))
	}).Limit(workspaceScanLimit + 1)
	if versions {
		return fileHistory(ctx, q)
	}
	var rows []storageRow
	err := q.Select(file.FieldID, file.FieldSize).Scan(ctx, &rows)
	return rows, err
}

func (w *Workspace) storageFiles(ctx context.Context, view, name, key, cursor string, size int) ([]WorkspaceItem, *PaginationResults, error) {
	var afterID int
	var afterBytes int64
	if cursor != "" {
		token, err := pageTokenFromString(cursor, w.hasher, hashid.FileID)
		if err != nil || token.String != key || token.ID < 1 || token.Bytes == nil || *token.Bytes < 0 {
			return nil, nil, ErrWorkspaceRequest
		}
		afterID, afterBytes = token.ID, *token.Bytes
	}
	versions := view == WorkspaceVersions
	rows, err := w.storageCandidates(ctx, versions, name, afterID, afterBytes)
	if err != nil {
		return nil, nil, err
	}
	items, next, err := w.resolveCandidates(ctx, size, lo.Map(rows, func(row storageRow, _ int) workspaceCandidate {
		item := WorkspaceItem{History: &FileHistory{}}
		if versions {
			item.History.Bytes, item.History.Count = row.Bytes, row.Count
		}
		return workspaceCandidate{id: row.ID, rank: row.Bytes, item: item}
	}))
	if err != nil {
		return nil, nil, err
	}
	if !versions && len(items) > 0 {
		ids := lo.Map(items, func(item WorkspaceItem, _ int) int { return item.File.ID })
		history, err := fileHistory(ctx, w.accountFiles(ids...))
		if err != nil {
			return nil, nil, err
		}
		byID := lo.KeyBy(history, func(row storageRow) int { return row.ID })
		for _, item := range items {
			row := byID[item.File.ID]
			item.History.Bytes, item.History.Count = row.Bytes, row.Count
		}
	}
	page := &PaginationResults{PageSize: size, IsCursor: true}
	if next != nil {
		page.NextPageToken, err = (&PageToken{String: key, ID: next.id, Bytes: &next.rank}).Encode(w.hasher, hashid.EncodeFileID)
		if err != nil {
			return nil, nil, err
		}
	}
	return items, page, nil
}
