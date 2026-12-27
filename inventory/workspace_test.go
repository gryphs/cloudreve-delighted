package inventory

import (
	"fmt"
	"sync"
	"testing"
	"time"

	"github.com/cloudreve/Cloudreve/v4/ent"
	we "github.com/cloudreve/Cloudreve/v4/ent/workspaceentry"
	"github.com/cloudreve/Cloudreve/v4/inventory/types"
	"github.com/cloudreve/Cloudreve/v4/pkg/hashid"
	"github.com/stretchr/testify/require"
)

func newWorkspaceFixture(t *testing.T) (*Workspace, *ent.File, *ent.File) {
	t.Helper()
	db, _, owner, _ := newFileDeleteTestClient(t)
	h, err := hashid.New("workspace-test")
	require.NoError(t, err)
	root := db.File.Create().SetOwnerID(owner.ID).SetName(RootFolderName).SetType(int(types.FileTypeFolder)).SaveX(t.Context())
	folder := db.File.Create().SetOwnerID(owner.ID).SetParent(root).SetName("Drafts").SetType(int(types.FileTypeFolder)).SaveX(t.Context())
	return NewWorkspace(db, owner.ID, h), root, folder
}

func TestWorkspaceFollowsFileIdentity(t *testing.T) {
	ctx := t.Context()
	w, root, folder := newWorkspaceFixture(t)
	db := w.db
	doc := db.File.Create().SetOwnerID(w.uid).SetParent(folder).SetType(int(types.FileTypeFile)).
		SetName("sales %_Q1 #1.txt").SetPrimaryEntity(12).SetSize(400).SaveX(ctx)
	db.Metadata.Create().SetFile(doc).SetName("private").SetValue("secret").SaveX(ctx)
	db.Metadata.Create().SetFile(doc).SetName("public").SetValue("ok").SetIsPublic(true).SaveX(ctx)
	db.Share.Create().SetFileID(doc.ID).SetUserID(w.uid).SetPassword("private").SaveX(ctx)

	resolved, err := w.Get(ctx, doc.ID)
	require.NoError(t, err)
	require.Equal(t, []string{folder.Name, doc.Name}, resolved.Path)
	require.Zero(t, resolved.OpenedAt)
	require.Zero(t, db.WorkspaceEntry.Query().CountX(ctx), "reads should never create history")

	ids := []int{doc.ID, doc.ID}
	require.NoError(t, w.Update(ctx, ids, WorkspaceRecent, true))
	require.NoError(t, w.Update(ctx, ids, WorkspaceStarred, true))
	entry := db.WorkspaceEntry.Query().OnlyX(ctx)
	require.Positive(t, entry.OpenedAt)
	require.Positive(t, entry.StarredAt)
	require.NoError(t, w.Update(ctx, ids, WorkspaceStarred, true))
	again := db.WorkspaceEntry.Query().OnlyX(ctx)
	require.Equal(t, entry.StarredAt, again.StarredAt)
	require.Equal(t, entry.OpenedAt, again.OpenedAt)
	original := db.File.GetX(ctx, doc.ID)
	require.True(t, doc.UpdatedAt.Equal(original.UpdatedAt))
	require.Equal(t, doc.PrimaryEntity, original.PrimaryEntity)
	require.Zero(t, db.User.GetX(ctx, w.uid).Storage)
	require.Zero(t, db.Activity.Query().CountX(ctx))

	db.File.UpdateOne(doc).SetParent(root).SetName("renamed.txt").SaveX(ctx)
	db.File.Create().SetOwnerID(w.uid).SetParent(folder).SetName(doc.Name).SetType(doc.Type).SaveX(ctx)
	items, _, err := w.List(ctx, WorkspaceStarred, "RENAMED", "", 10)
	require.NoError(t, err)
	require.Len(t, items, 1)
	require.Equal(t, doc.ID, items[0].File.ID)
	require.Equal(t, []string{"renamed.txt"}, items[0].Path)
	require.Len(t, items[0].File.Edges.Metadata, 1)
	require.Equal(t, "public", items[0].File.Edges.Metadata[0].Name)
	require.Len(t, items[0].File.Edges.Shares, 1)
	require.Empty(t, items[0].File.Edges.Shares[0].Password)
	require.NoError(t, w.Update(ctx, ids, WorkspaceStarred, false))
	require.Equal(t, entry.OpenedAt, db.WorkspaceEntry.Query().OnlyX(ctx).OpenedAt)
	require.NoError(t, w.Update(ctx, ids, WorkspaceRecent, false))
	require.NoError(t, w.Update(ctx, ids, WorkspaceRecent, false))
	require.Zero(t, db.WorkspaceEntry.Query().CountX(ctx))
}

func TestWorkspaceRejectsUnavailableFilesAtomically(t *testing.T) {
	ctx := t.Context()
	w, root, folder := newWorkspaceFixture(t)
	db := w.db
	other := db.User.Create().SetNick("Bob").SetEmail("b@example.org").SetGroupID(1).SaveX(ctx)
	foreign := db.File.Create().SetName("").SetOwner(other).SetType(int(types.FileTypeFolder)).SaveX(ctx)
	foreignDoc := db.File.Create().SetParent(foreign).SetName("secret").SetOwner(other).SetType(int(types.FileTypeFile)).SaveX(ctx)
	child := func(parent *ent.File, name string) *ent.File {
		return db.File.Create().SetName(name).SetParent(parent).SetOwnerID(w.uid).SetType(int(types.FileTypeFile)).SaveX(ctx)
	}
	symlink := db.File.Create().SetName("link").SetParent(root).SetOwnerID(w.uid).
		SetType(int(types.FileTypeFolder)).SetIsSymbolic(true).SaveX(ctx)
	upload := child(root, "unfinished")
	db.Metadata.Create().SetFile(upload).SetName(MetadataUploadSessionID).SetValue("123").SaveX(ctx)
	finished := child(root, "finished")
	db.Metadata.Create().SetFile(finished).SetName(MetadataUploadSessionID).SetValue("old").SetDeletedAt(time.Now()).SaveX(ctx)
	visible, lookupErr := ResolveOwnedFiles(ctx, db, w.uid, []int{foreignDoc.ID, upload.ID, finished.ID}, false)
	require.NoError(t, lookupErr)
	require.Len(t, visible, 1)
	require.Contains(t, visible, finished.ID, "only live upload markers on the candidate itself can hide it")
	cycle := db.File.Create().SetName("cycle").SetParent(root).SetOwnerID(w.uid).SetType(int(types.FileTypeFolder)).SaveX(ctx)
	db.File.UpdateOne(cycle).SetParent(cycle).SaveX(ctx)
	for _, id := range []int{0, 1000000, root.ID, foreignDoc.ID, child(foreign, "mixed-owner").ID, symlink.ID,
		child(symlink, "linked").ID, upload.ID, cycle.ID, child(cycle, "cycle-child").ID, child(upload, "bad-parent").ID} {
		_, err := w.Get(ctx, id)
		require.ErrorIs(t, err, ErrWorkspaceUnavailable, "file %d", id)
		require.ErrorIs(t, w.Update(ctx, []int{folder.ID, id}, WorkspaceStarred, true), ErrWorkspaceUnavailable)
	}
	require.Zero(t, db.WorkspaceEntry.Query().CountX(ctx))
	require.ErrorIs(t, w.Update(ctx, nil, WorkspaceRecent, false), ErrWorkspaceRequest)
	require.ErrorIs(t, w.Update(ctx, make([]int, 101), WorkspaceRecent, true), ErrWorkspaceRequest)
	require.ErrorIs(t, w.Update(ctx, []int{folder.ID}, "other", true), ErrWorkspaceRequest)
	require.ErrorIs(t, NewWorkspace(db, 0, w.hasher).Update(ctx, []int{folder.ID}, WorkspaceRecent, true), ErrWorkspaceUnavailable)

	doc := child(folder, "budget")
	ids := []int{folder.ID, doc.ID}
	require.NoError(t, w.Update(ctx, ids, WorkspaceStarred, true))
	require.NoError(t, w.Update(ctx, ids, WorkspaceRecent, true))
	otherWorkspace := NewWorkspace(db, other.ID, w.hasher)
	require.NoError(t, otherWorkspace.Update(ctx, []int{foreignDoc.ID}, WorkspaceRecent, true))
	db.File.UpdateOne(folder).ClearParent().SetName("trash-item").SaveX(ctx)
	for _, view := range []string{WorkspaceStarred, WorkspaceRecent} {
		items, page, err := w.List(ctx, view, "", "", 1)
		require.NoError(t, err)
		require.Empty(t, items)
		require.Empty(t, page.NextPageToken)
		require.ErrorIs(t, w.Update(ctx, ids, view, true), ErrWorkspaceUnavailable)
	}
	_, err := w.Get(ctx, doc.ID)
	require.ErrorIs(t, err, ErrWorkspaceUnavailable)
	require.NoError(t, w.ClearRecent(ctx))
	db.File.UpdateOne(folder).SetName("restored").SetParent(root).SaveX(ctx)
	resolved, err := w.Get(ctx, doc.ID)
	require.NoError(t, err)
	require.Equal(t, []string{"restored", doc.Name}, resolved.Path)
	require.Positive(t, resolved.StarredAt)
	require.Zero(t, resolved.OpenedAt)
	otherItem, err := otherWorkspace.Get(ctx, foreignDoc.ID)
	require.NoError(t, err)
	require.Positive(t, otherItem.OpenedAt)
	require.NoError(t, db.File.DeleteOne(doc).Exec(ctx))
	_, err = w.Get(ctx, doc.ID)
	require.ErrorIs(t, err, ErrWorkspaceUnavailable)
}

func TestWorkspaceKeysetAndBatching(t *testing.T) {
	ctx := t.Context()
	f := newFileSearchFixture(t)
	w := NewWorkspace(f.client, f.owner, f.files.hasher)
	ids := make([]int, 0, 40)
	for i, parent := range f.roots[:40] {
		doc := w.db.File.Create().SetName(fmt.Sprintf("Sales%%_%02d", i)).SetParent(parent).
			SetOwnerID(w.uid).SetType(int(types.FileTypeFile)).SaveX(ctx)
		ids = append(ids, doc.ID)
	}
	require.NoError(t, w.Update(ctx, ids, WorkspaceStarred, true))
	f.driver.args = nil
	items, page, err := w.List(ctx, WorkspaceStarred, "sales%_", "", 25)
	require.NoError(t, err)
	require.Len(t, items, 25)
	require.NotEmpty(t, page.NextPageToken)
	require.LessOrEqual(t, len(f.driver.args), 6, "one marks, files, metadata and shares query, plus one per ancestor level")
	for i, item := range items {
		require.Equal(t, ids[len(ids)-1-i], item.File.ID)
	}
	// A new item at the head must not shift the next page.
	require.NoError(t, w.Update(ctx, []int{f.roots[45].ID}, WorkspaceStarred, true))
	items, last, err := w.List(ctx, WorkspaceStarred, "sales%_", page.NextPageToken, 25)
	require.NoError(t, err)
	require.Len(t, items, 15)
	require.Empty(t, last.NextPageToken)
	for i, item := range items {
		require.Equal(t, ids[14-i], item.File.ID)
	}
	for _, view := range []string{WorkspaceRecent, "other"} {
		_, _, err = w.List(ctx, view, "", page.NextPageToken, 25)
		require.ErrorIs(t, err, ErrWorkspaceRequest)
	}
	_, _, err = w.List(ctx, WorkspaceStarred, "", "invalid", 25)
	require.ErrorIs(t, err, ErrWorkspaceRequest)
	_, _, err = NewWorkspace(w.db, 2, w.hasher).List(ctx, WorkspaceStarred, "", page.NextPageToken, 25)
	require.ErrorIs(t, err, ErrWorkspaceRequest)
}

func TestWorkspaceConcurrentHistoryLimit(t *testing.T) {
	ctx := t.Context()
	w, _, folder := newWorkspaceFixture(t)
	var ids []int
	for i := 0; i < 114; i++ {
		doc := w.db.File.Create().SetName(fmt.Sprintf("budget-%d", i)).SetParent(folder).
			SetOwnerID(w.uid).SetType(int(types.FileTypeFile)).SaveX(ctx)
		ids = append(ids, doc.ID)
	}
	require.NoError(t, w.Update(ctx, ids[:100], WorkspaceStarred, true))
	require.NoError(t, w.Update(ctx, ids[:100], WorkspaceRecent, true))
	w.db.WorkspaceEntry.Update().Where(we.UserID(w.uid)).SetOpenedAt(10).ExecX(ctx)
	var wg sync.WaitGroup
	errs := make(chan error, 16)
	for _, id := range append(ids[100:], ids[99], ids[99]) {
		wg.Go(func() { errs <- w.Update(ctx, []int{id}, WorkspaceRecent, true) })
	}
	wg.Wait()
	close(errs)
	for err := range errs {
		require.NoError(t, err)
	}
	items, page, err := w.List(ctx, WorkspaceRecent, "", "", 100)
	require.NoError(t, err)
	require.Empty(t, page.NextPageToken)
	require.Len(t, items, 100)
	for _, item := range items {
		require.GreaterOrEqual(t, item.File.ID, ids[14])
	}
	require.Equal(t, 114, w.db.WorkspaceEntry.Query().CountX(ctx))
	require.NoError(t, w.ClearRecent(ctx))
	require.NoError(t, w.ClearRecent(ctx))
	require.Equal(t, 100, w.db.WorkspaceEntry.Query().CountX(ctx))
	require.Equal(t, 100, w.db.WorkspaceEntry.Query().Where(we.StarredAtGT(0), we.OpenedAt(0)).CountX(ctx))
}

func TestWorkspaceStarQueryIsChunkedAndPrivate(t *testing.T) {
	f := newFileSearchFixture(t)
	w := NewWorkspace(f.client, f.owner, f.files.hasher)
	ids := make([]int, 32767)
	for i := range ids {
		ids[i] = i + 1
	}
	require.NoError(t, w.Update(t.Context(), []int{f.roots[1].ID}, WorkspaceStarred, true))
	require.NoError(t, w.Update(t.Context(), []int{f.roots[2].ID}, WorkspaceRecent, true))
	f.driver.args = nil
	f.driver.limit = 1002
	stars, err := w.Stars(t.Context(), ids)
	require.NoError(t, err)
	require.Len(t, f.driver.args, 33)
	require.Equal(t, map[int]bool{f.roots[1].ID: true}, stars)
	stars, err = NewWorkspace(f.client, 2, w.hasher).Stars(t.Context(), ids[:100])
	require.NoError(t, err)
	require.Empty(t, stars)
}

func TestWorkspaceContinuesPastHiddenBatch(t *testing.T) {
	ctx := t.Context()
	w, root, folder := newWorkspaceFixture(t)
	visible := w.db.File.Create().SetName("report").SetOwnerID(w.uid).SetParent(root).SetType(int(types.FileTypeFile)).SaveX(ctx)
	require.NoError(t, w.Update(ctx, []int{visible.ID}, WorkspaceStarred, true))
	for batch := 0; batch < 5; batch++ {
		create := make([]*ent.FileCreate, 100)
		for i := range create {
			create[i] = w.db.File.Create().SetName(fmt.Sprintf("hidden-%d-%d", batch, i)).
				SetOwnerID(w.uid).SetParent(folder).SetType(int(types.FileTypeFile))
		}
		files := w.db.File.CreateBulk(create...).SaveX(ctx)
		ids := make([]int, len(files))
		for i, doc := range files {
			ids[i] = doc.ID
		}
		require.NoError(t, w.Update(ctx, ids, WorkspaceStarred, true))
	}
	w.db.File.UpdateOne(folder).ClearParent().SetName("trash").SaveX(ctx)
	first, page, err := w.List(ctx, WorkspaceStarred, "", "", 100)
	require.NoError(t, err)
	require.Empty(t, first)
	require.NotEmpty(t, page.NextPageToken)
	second, last, err := w.List(ctx, WorkspaceStarred, "", page.NextPageToken, 100)
	require.NoError(t, err)
	require.Len(t, second, 1)
	require.Equal(t, visible.ID, second[0].File.ID)
	require.Empty(t, last.NextPageToken)
}
