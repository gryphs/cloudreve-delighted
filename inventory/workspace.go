package inventory

import (
	"context"
	"errors"
	"time"

	"entgo.io/ent/dialect"
	"entgo.io/ent/dialect/sql"
	"github.com/cloudreve/Cloudreve/v4/ent"
	"github.com/cloudreve/Cloudreve/v4/ent/file"
	"github.com/cloudreve/Cloudreve/v4/ent/predicate"
	"github.com/cloudreve/Cloudreve/v4/ent/user"
	we "github.com/cloudreve/Cloudreve/v4/ent/workspaceentry"
	"github.com/cloudreve/Cloudreve/v4/pkg/hashid"
	"github.com/samber/lo"
)

const (
	WorkspaceRecent    = "recent"
	WorkspaceStarred   = "starred"
	WorkspaceReviews   = "reviews"
	WorkspaceLargest   = "largest"
	WorkspaceVersions  = "versions"
	WorkspaceLimit     = 100
	workspaceScanLimit = 5 * WorkspaceLimit
)

var (
	ErrWorkspaceUnavailable = errors.New("workspace file unavailable")
	ErrWorkspaceRequest     = errors.New("invalid workspace request")
)

type Workspace struct {
	db     *ent.Client
	uid    int
	hasher hashid.Encoder
}

func NewWorkspace(db *ent.Client, uid int, hasher hashid.Encoder) *Workspace {
	return &Workspace{db: db, uid: uid, hasher: hasher}
}

type WorkspaceItem struct {
	OwnedFile
	StarredAt    int64
	OpenedAt     int64
	OpenThreads  int
	LastThreadAt int64
	History      *FileHistory
}

func (w *Workspace) Get(ctx context.Context, id int) (*WorkspaceItem, error) {
	files, err := ResolveOwnedFiles(ctx, w.db, w.uid, []int{id}, true)
	if err != nil {
		return nil, err
	}
	item, ok := files[id]
	if !ok {
		return nil, ErrWorkspaceUnavailable
	}
	entry, err := w.db.WorkspaceEntry.Query().Where(we.UserID(w.uid), we.FileID(id)).Only(ctx)
	if ent.IsNotFound(err) {
		return &WorkspaceItem{OwnedFile: item}, nil
	}
	if err != nil {
		return nil, err
	}
	return &WorkspaceItem{OwnedFile: item, StarredAt: entry.StarredAt, OpenedAt: entry.OpenedAt}, nil
}

func beforeWorkspaceItem(view string, at int64, id int) predicate.WorkspaceEntry {
	beforeID := predicate.WorkspaceEntry(sql.FieldLT(we.FieldFileID, id))
	if view == WorkspaceRecent {
		return we.Or(we.OpenedAtLT(at), we.And(we.OpenedAt(at), beforeID))
	}
	return we.Or(we.StarredAtLT(at), we.And(we.StarredAt(at), beforeID))
}

// List uses the file ID as a deterministic tie breaker, including when a
// single operation marks a whole batch with the same timestamp.
func (w *Workspace) List(ctx context.Context, view, name, cursor string, size int) ([]WorkspaceItem, *PaginationResults, error) {
	if w.uid <= 0 || size < 1 || size > WorkspaceLimit {
		return nil, nil, ErrWorkspaceRequest
	}
	key := view + "/" + hashid.EncodeUserID(w.hasher, w.uid)
	switch view {
	case WorkspaceLargest, WorkspaceVersions:
		return w.storageFiles(ctx, view, name, key, cursor, size)
	case WorkspaceRecent, WorkspaceStarred, WorkspaceReviews:
	default:
		return nil, nil, ErrWorkspaceRequest
	}
	var afterID int
	var afterTime int64
	if cursor != "" {
		token, err := pageTokenFromString(cursor, w.hasher, hashid.FileID)
		if err != nil || token.String != key || token.ID < 1 || token.Time.UnixMicro() <= 0 {
			return nil, nil, ErrWorkspaceRequest
		}
		afterID, afterTime = token.ID, token.Time.UnixMicro()
	}
	if view == WorkspaceReviews {
		return w.reviews(ctx, name, key, afterID, afterTime, size)
	}
	pagination := &PaginationResults{PageSize: size, IsCursor: true}
	items := make([]WorkspaceItem, 0, size)
	query := w.db.WorkspaceEntry.Query().Where(we.UserID(w.uid))
	if view == WorkspaceRecent {
		query.Where(we.OpenedAtGT(0)).Order(ent.Desc(we.FieldOpenedAt, we.FieldFileID))
	} else {
		query.Where(we.StarredAtGT(0)).Order(ent.Desc(we.FieldStarredAt, we.FieldFileID))
	}
	if name != "" {
		query.Where(we.HasFileWith(file.OwnerID(w.uid), file.NameContainsFold(name)))
	}

	// Limit work even if many stars belong to a folder now in the trash.
	// A continuation can then advance over an entirely hidden batch.
	for scanned := 0; scanned < workspaceScanLimit; {
		batch := min(max(size+1-len(items), 16), workspaceScanLimit-scanned)
		q := query.Clone()
		if afterID > 0 {
			q.Where(beforeWorkspaceItem(view, afterTime, afterID))
		}
		entries, err := q.Limit(batch + 1).All(ctx)
		if err != nil {
			return nil, nil, err
		}
		more := len(entries) > batch
		if more {
			entries = entries[:batch]
		}
		ids := lo.Map(entries, func(e *ent.WorkspaceEntry, _ int) int { return e.FileID })
		files, err := ResolveOwnedFiles(ctx, w.db, w.uid, ids, true)
		if err != nil {
			return nil, nil, err
		}
		for _, entry := range entries {
			item, visible := files[entry.FileID]
			if visible && len(items) == size {
				// Leave this extra, visible result for the next page.
				more = true
				break
			}
			afterID, afterTime = entry.FileID, entry.StarredAt
			if view == WorkspaceRecent {
				afterTime = entry.OpenedAt
			}
			scanned++
			if visible {
				items = append(items, WorkspaceItem{OwnedFile: item, StarredAt: entry.StarredAt, OpenedAt: entry.OpenedAt})
			}
		}
		if !more {
			return items, pagination, nil
		}
		if len(items) == size || scanned == workspaceScanLimit {
			pagination.NextPageToken, err = w.cursor(key, afterID, afterTime)
			if err != nil {
				return nil, nil, err
			}
			break
		}
	}
	return items, pagination, nil
}

func (w *Workspace) cursor(key string, id int, micros int64) (string, error) {
	at := time.UnixMicro(micros).UTC()
	return (&PageToken{String: key, ID: id, Time: &at}).Encode(w.hasher, hashid.EncodeFileID)
}

func (w *Workspace) Update(ctx context.Context, ids []int, view string, enabled bool) error {
	if len(ids) == 0 || len(ids) > WorkspaceLimit || view != WorkspaceRecent && view != WorkspaceStarred {
		return ErrWorkspaceRequest
	}
	return w.write(ctx, lo.Uniq(ids), view, enabled)
}

func (w *Workspace) ClearRecent(ctx context.Context) error {
	return w.write(ctx, nil, WorkspaceRecent, false)
}

func (w *Workspace) write(ctx context.Context, ids []int, view string, enabled bool) error {
	if w.uid <= 0 {
		return ErrWorkspaceUnavailable
	}
	tx, err := w.db.Tx(ctx)
	if err != nil {
		return err
	}
	defer tx.Rollback()

	// Serialize writers for the same account before reading or pruning its
	// history. SQLite already uses one connection. Never update the user row.
	_, err = tx.User.Query().Unique(false).Where(user.ID(w.uid), user.StatusEQ(user.StatusActive), func(s *sql.Selector) {
		if s.Dialect() != dialect.SQLite {
			s.ForUpdate()
		}
	}).OnlyID(ctx)
	if ent.IsNotFound(err) {
		return ErrWorkspaceUnavailable
	}
	if err != nil {
		return err
	}
	if len(ids) > 0 {
		files, err := ResolveOwnedFiles(ctx, tx.Client(), w.uid, ids, false)
		if err != nil {
			return err
		}
		if len(files) != len(ids) {
			return ErrWorkspaceUnavailable
		}
	}

	if enabled {
		if err := w.mark(ctx, tx, ids, view); err != nil {
			return err
		}
	} else {
		var scope []predicate.WorkspaceEntry
		if len(ids) > 0 {
			scope = append(scope, we.FileIDIn(ids...))
		}
		if err := w.remove(ctx, tx, view, scope...); err != nil {
			return err
		}
	}
	if err := tx.Commit(); err != nil {
		return err
	}
	kind := ChangeRecent
	if view == WorkspaceStarred {
		kind = ChangeStarred
	}
	NotifyAfterCommit(ctx, Change{OwnerID: w.uid, Kind: kind})
	return nil
}

func (w *Workspace) mark(ctx context.Context, tx *ent.Tx, ids []int, view string) error {
	now := time.Now().UnixMicro()
	rows := make([]*ent.WorkspaceEntryCreate, 0, len(ids))
	for _, id := range ids {
		row := tx.WorkspaceEntry.Create().SetUserID(w.uid).SetFileID(id)
		if view == WorkspaceRecent {
			row.SetOpenedAt(now)
		} else {
			row.SetStarredAt(now)
		}
		rows = append(rows, row)
	}
	upsert := tx.WorkspaceEntry.CreateBulk(rows...).OnConflictColumns(we.FieldUserID, we.FieldFileID)
	if view == WorkspaceStarred {
		// Repeating an add-star must not reorder existing stars. An existing
		// recent-only entry still needs its first star time.
		if err := upsert.Ignore().Exec(ctx); err != nil {
			return err
		}
		return tx.WorkspaceEntry.Update().Where(we.UserID(w.uid), we.FileIDIn(ids...), we.StarredAt(0)).
			SetStarredAt(now).Exec(ctx)
	}

	if err := upsert.UpdateOpenedAt().Exec(ctx); err != nil {
		return err
	}
	last, err := tx.WorkspaceEntry.Query().Where(we.UserID(w.uid), we.OpenedAtGT(0)).
		Order(ent.Desc(we.FieldOpenedAt, we.FieldFileID)).Offset(WorkspaceLimit - 1).First(ctx)
	if ent.IsNotFound(err) {
		return nil
	}
	if err != nil {
		return err
	}
	return w.remove(ctx, tx, WorkspaceRecent, beforeWorkspaceItem(WorkspaceRecent, last.OpenedAt, last.FileID))
}

func (w *Workspace) remove(ctx context.Context, tx *ent.Tx, view string, scope ...predicate.WorkspaceEntry) error {
	scope = append(scope, we.UserID(w.uid))
	update := tx.WorkspaceEntry.Update().Where(scope...)
	remove := tx.WorkspaceEntry.Delete().Where(scope...)
	if view == WorkspaceRecent {
		remove.Where(we.OpenedAtGT(0), we.StarredAt(0))
		update.Where(we.OpenedAtGT(0)).SetOpenedAt(0)
	} else {
		remove.Where(we.StarredAtGT(0), we.OpenedAt(0))
		update.Where(we.StarredAtGT(0)).SetStarredAt(0)
	}
	if _, err := remove.Exec(ctx); err != nil {
		return err
	}
	return update.Exec(ctx)
}

// Stars fetches only the current account's star flags for already-authorized
// items. Normal explorer pages can be larger than workspace pages.
func (w *Workspace) Stars(ctx context.Context, ids []int) (map[int]bool, error) {
	if w.uid <= 0 {
		return nil, ErrWorkspaceUnavailable
	}
	stars := make(map[int]bool)
	for _, batch := range lo.Chunk(ids, 1000) {
		rows, err := w.db.WorkspaceEntry.Query().Where(we.UserID(w.uid), we.FileIDIn(batch...), we.StarredAtGT(0)).
			Select(we.FieldFileID).Ints(ctx)
		if err != nil {
			return nil, err
		}
		for _, id := range rows {
			stars[id] = true
		}
	}
	return stars, nil
}
