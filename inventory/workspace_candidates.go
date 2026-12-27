package inventory

import (
	"context"

	"github.com/cloudreve/Cloudreve/v4/ent"
	we "github.com/cloudreve/Cloudreve/v4/ent/workspaceentry"
	"github.com/samber/lo"
)

type workspaceCandidate struct {
	id   int
	rank int64
	item WorkspaceItem
}

// resolveCandidates runs after sorting or grouping compact rows in SQL.
// Load current paths in batches and check the full ancestry. A continuation
// can advance over even a completely hidden batch of descendants in the trash.
func (w *Workspace) resolveCandidates(ctx context.Context, size int, rows []workspaceCandidate) ([]WorkspaceItem, *workspaceCandidate, error) {
	items := make([]WorkspaceItem, 0, size)
	var next, last *workspaceCandidate
	if len(rows) > workspaceScanLimit {
		rows = rows[:workspaceScanLimit]
		next = &rows[len(rows)-1]
	}
resolve:
	for _, batch := range lo.Chunk(rows, max(size+1, 64)) {
		ids := lo.Map(batch, func(row workspaceCandidate, _ int) int { return row.id })
		files, err := ResolveOwnedFiles(ctx, w.db, w.uid, ids, true)
		if err != nil {
			return nil, nil, err
		}
		for i := range batch {
			row := &batch[i]
			f, ok := files[row.id]
			if !ok {
				continue
			}
			if len(items) == size {
				next = last
				break resolve
			}
			row.item.OwnedFile = f
			items = append(items, row.item)
			last = row
		}
	}

	// Files can appear here before they have been opened or starred.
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
	return items, next, nil
}
