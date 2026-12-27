package inventory

import (
	"fmt"
	"testing"
	"time"

	"github.com/cloudreve/Cloudreve/v4/ent"
	"github.com/cloudreve/Cloudreve/v4/ent/file"
	"github.com/cloudreve/Cloudreve/v4/ent/user"
	"github.com/cloudreve/Cloudreve/v4/inventory/types"
	"github.com/cloudreve/Cloudreve/v4/pkg/hashid"
	"github.com/stretchr/testify/require"
)

func TestWorkspaceStorageByFileReference(t *testing.T) {
	ctx := t.Context()
	db, fc, owner, policy := newFileDeleteTestClient(t)
	h, err := hashid.New("storage")
	require.NoError(t, err)
	w := NewWorkspace(db, owner.ID, h)
	other := db.User.Create().SetGroupID(owner.GroupUsers).SetEmail("other@example.org").SetNick("other").SaveX(ctx)
	reader := NewWorkspace(db, other.ID, h)
	db.User.UpdateOne(owner).SetStorage(123456).ExecX(ctx)
	check := func(ws *Workspace, want StorageSummary) {
		t.Helper()
		got, err := ws.Storage(ctx)
		require.NoError(t, err)
		require.Equal(t, &want, got)
		require.EqualValues(t, 123456, db.User.GetX(ctx, owner.ID).Storage)
	}
	check(w, StorageSummary{})
	_, err = NewWorkspace(db, 0, h).Storage(ctx)
	require.ErrorIs(t, err, ErrWorkspaceRequest)

	root := db.File.Create().SetName("").SetOwner(owner).SetType(int(types.FileTypeFolder)).SaveX(ctx)
	dir := db.File.Create().SetName("folder").SetOwner(owner).SetParent(root).SetType(int(types.FileTypeFolder)).SaveX(ctx)
	otherRoot := db.File.Create().SetName("").SetOwner(other).SetType(int(types.FileTypeFolder)).SaveX(ctx)
	makeEntity := func(kind types.EntityType, size int64) *ent.Entity {
		return db.Entity.Create().SetSource(fmt.Sprintf("private-%d-%d", kind, size)).SetStoragePolicyID(policy.ID).
			SetUserID(owner.ID).SetSize(size).SetType(int(kind)).SetReferenceCount(1).SaveX(ctx)
	}
	current := makeEntity(types.EntityTypeVersion, 7)
	old := makeEntity(types.EntityTypeVersion, 6)
	thumbnail := makeEntity(types.EntityTypeThumbnail, 3)
	live := makeEntity(types.EntityTypeLivePhoto, 5)
	doc := db.File.Create().SetName("draft").SetOwner(owner).SetParent(dir).SetType(int(types.FileTypeFile)).
		SetSize(7).SetPrimaryEntity(current.ID).AddEntities(current, old, thumbnail, live).SaveX(ctx)
	source := db.File.Query().Where(file.ID(doc.ID)).WithMetadata().WithEntities().OnlyX(ctx)
	check(w, StorageSummary{CurrentBytes: 7, HistoryBytes: 6, HistoryCount: 1, AuxiliaryBytes: 8})
	copyTo := func(dst *ent.File) *ent.File {
		t.Helper()
		copied, _, err := fc.Copy(ctx, &CopyParameter{Files: []*ent.File{source}, DstMap: map[int][]*ent.File{dir.ID: {dst}}})
		require.NoError(t, err)
		return copied[doc.ID][0]
	}
	duplicate := copyTo(root)
	copyTo(otherRoot)
	check(reader, StorageSummary{CurrentBytes: 7})
	both := StorageSummary{CurrentBytes: 14, HistoryBytes: 12, HistoryCount: 2, AuxiliaryBytes: 16}
	check(w, both)
	for _, view := range []string{WorkspaceLargest, WorkspaceVersions} {
		page, result, err := w.List(ctx, view, "DRAFT", "", 1)
		require.NoError(t, err)
		require.Len(t, page, 1)
		require.Equal(t, duplicate.ID, page[0].File.ID)
		require.Equal(t, &FileHistory{Count: 1, Bytes: 6}, page[0].History)
		require.NotEmpty(t, result.NextPageToken)
		next, done, err := w.List(ctx, view, "DRAFT", result.NextPageToken, 1)
		require.NoError(t, err)
		require.Len(t, next, 1)
		require.Equal(t, doc.ID, next[0].File.ID)
		require.Empty(t, done.NextPageToken)
	}
	require.True(t, db.File.GetX(ctx, doc.ID).UpdatedAt.Equal(doc.UpdatedAt))
	require.Zero(t, db.WorkspaceEntry.Query().CountX(ctx))

	db.File.UpdateOne(dir).ClearParent().SetName("trashed").ExecX(ctx)
	check(w, both)
	for _, view := range []string{WorkspaceLargest, WorkspaceVersions} {
		rows, _, err := w.List(ctx, view, "", "", 10)
		require.NoError(t, err)
		require.Len(t, rows, 1)
		require.Equal(t, duplicate.ID, rows[0].File.ID)
	}
	db.File.UpdateOne(dir).SetParent(root).SetName("restored").ExecX(ctx)
	db.File.UpdateOne(doc).SetPrimaryEntity(old.ID).SetSize(6).ExecX(ctx)
	check(w, StorageSummary{CurrentBytes: 13, HistoryBytes: 13, HistoryCount: 2, AuxiliaryBytes: 16})
	rows, _, err := w.List(ctx, WorkspaceVersions, "", "", 10)
	require.NoError(t, err)
	require.Len(t, rows, 2)
	require.Equal(t, []string{"restored", "draft"}, rows[0].Path)
	require.Equal(t, &FileHistory{Bytes: 7, Count: 1}, rows[0].History)
	rows, _, err = w.List(ctx, WorkspaceLargest, "", "", 10)
	require.NoError(t, err)
	require.Equal(t, duplicate.ID, rows[0].File.ID)
	require.Equal(t, &FileHistory{Bytes: 6, Count: 1}, rows[0].History)
	db.Entity.UpdateOne(live).SetDeletedAt(time.Now()).ExecX(ctx)
	check(w, StorageSummary{CurrentBytes: 13, HistoryBytes: 13, HistoryCount: 2, AuxiliaryBytes: 6})
	db.User.UpdateOne(owner).SetStatus(user.StatusManualBanned).ExecX(ctx)
	check(w, StorageSummary{})
	rows, _, err = w.List(ctx, WorkspaceLargest, "", "", 10)
	require.NoError(t, err)
	require.Empty(t, rows)
}

func TestWorkspaceStoragePaginationAndQueryBudget(t *testing.T) {
	ctx := t.Context()
	f := newFileSearchFixture(t)
	db, w := f.client, NewWorkspace(f.client, f.owner, f.files.hasher)
	policy := db.StoragePolicy.Create().SetName("local").SetType(string(types.PolicyTypeLocal)).
		SetDirNameRule("uploads").SetFileNameRule("{originname}").SetSettings(&types.PolicySetting{}).SaveX(ctx)
	makeVersion := func(name string, size int64) *ent.Entity {
		return db.Entity.Create().SetType(int(types.EntityTypeVersion)).SetSource(name).
			SetSize(size).SetReferenceCount(40).SetStoragePolicyID(policy.ID).SetUserID(w.uid).SaveX(ctx)
	}
	const big = int64(1 << 42)
	current, oldZero := makeVersion("primary", 0), makeVersion("previous", 0)
	bigCurrent, oldBig := makeVersion("primary-big", big), makeVersion("previous-big", big)
	makeDoc := func(i int, name string) *ent.FileCreate {
		return db.File.Create().SetName(name).SetParent(f.roots[i]).SetType(int(types.FileTypeFile)).SetOwnerID(w.uid)
	}
	// Creating an empty text file does not create an entity.
	empty := makeDoc(45, "usage%_empty").SaveX(ctx)
	ids := make([]int, 40)
	for i := range ids {
		doc := makeDoc(i, "Usage%_doc")
		if i >= 32 {
			doc.SetSize(big).SetPrimaryEntity(bigCurrent.ID).AddEntities(bigCurrent, oldBig, oldZero)
		} else {
			doc.SetPrimaryEntity(current.ID).AddEntities(current, oldZero)
		}
		ids[i] = doc.SaveX(ctx).ID
	}
	require.NoError(t, w.Update(ctx, []int{ids[39]}, WorkspaceStarred, true))
	makeDoc(40, "usageFakeB").SetSize(big * 2).AddEntities(oldBig).SaveX(ctx)
	makeDoc(41, "usage%_symbolic").SetIsSymbolic(true).SetSize(big * 2).AddEntities(oldBig).SaveX(ctx)
	pending := makeDoc(42, "usage%_pending").SetSize(big * 2).AddEntities(oldBig).SaveX(ctx)
	db.Metadata.Create().SetFile(pending).SetName(MetadataUploadSessionID).SetValue("temporary").SaveX(ctx)
	db.File.Create().SetName("usage%_folder").SetOwnerID(w.uid).SetParent(f.roots[43]).
		SetType(int(types.FileTypeFolder)).SetSize(big * 2).AddEntities(oldBig).SaveX(ctx)
	f.driver.args = nil
	summary, err := w.Storage(ctx)
	require.NoError(t, err)
	require.Equal(t, &StorageSummary{CurrentBytes: 8 * big, HistoryBytes: 11 * big, HistoryCount: 51}, summary)
	require.Len(t, f.driver.args, 1, "analysis must aggregate in a single query")

	for _, view := range []string{WorkspaceLargest, WorkspaceVersions} {
		t.Run(view, func(t *testing.T) {
			cursor := ""
			limits := []int{4, 21, 15}
			if view == WorkspaceLargest {
				limits = append(limits, 1) // The empty file with no entities.
			}
			remaining := len(ids)
			for i, limit := range limits {
				f.driver.args = nil
				rows, page, err := w.List(ctx, view, "usage%_", cursor, limit)
				require.NoError(t, err)
				require.LessOrEqual(t, len(f.driver.args), 8, "one candidate scan, summaries, metadata, shares, two levels, marks, optional per-page history")
				require.Len(t, rows, limit)
				for _, row := range rows {
					remaining--
					idx := remaining
					if idx < 0 {
						require.Equal(t, empty.ID, row.File.ID)
						require.Equal(t, &FileHistory{}, row.History)
						continue
					}
					require.Equal(t, ids[idx], row.File.ID)
					require.Equal(t, idx == 39, row.StarredAt > 0)
					if idx >= 32 {
						require.Equal(t, &FileHistory{Count: 2, Bytes: big}, row.History)
					} else {
						require.Equal(t, &FileHistory{Count: 1}, row.History, "a historical zero-byte version still counts")
					}
				}
				cursor = page.NextPageToken
				if i == len(limits)-1 {
					require.Empty(t, cursor)
					break
				}
				require.NotEmpty(t, cursor)
				token, err := pageTokenFromString(cursor, w.hasher, hashid.FileID)
				require.NoError(t, err)
				require.NotNil(t, token.Bytes)
				if i == 0 {
					require.Equal(t, big, *token.Bytes)
				} else {
					require.Zero(t, *token.Bytes)
				}
				for _, other := range []string{WorkspaceRecent, WorkspaceReviews, WorkspaceLargest, WorkspaceVersions} {
					if view == other {
						continue
					}
					_, _, err = w.List(ctx, other, "", cursor, 10)
					require.ErrorIs(t, err, ErrWorkspaceRequest)
				}
				_, _, err = NewWorkspace(db, w.uid+1, w.hasher).List(ctx, view, "", cursor, 10)
				require.ErrorIs(t, err, ErrWorkspaceRequest)
			}
			negative := int64(-1)
			for _, rank := range []*int64{nil, &negative} {
				bad, err := (&PageToken{String: view + "/" + hashid.EncodeUserID(w.hasher, w.uid),
					ID: ids[0], Bytes: rank}).Encode(w.hasher, hashid.EncodeFileID)
				require.NoError(t, err)
				_, _, err = w.List(ctx, view, "", bad, 10)
				require.ErrorIs(t, err, ErrWorkspaceRequest)
			}
			require.ErrorIs(t, w.Update(ctx, ids, view, true), ErrWorkspaceRequest)
		})
	}
}
