package inventory

import (
	"fmt"
	"testing"
	"time"

	"github.com/cloudreve/Cloudreve/v4/ent"
	"github.com/cloudreve/Cloudreve/v4/ent/user"
	"github.com/cloudreve/Cloudreve/v4/inventory/types"
	"github.com/cloudreve/Cloudreve/v4/pkg/boolset"
	"github.com/cloudreve/Cloudreve/v4/pkg/util"
	"github.com/stretchr/testify/require"
)

func TestWorkspaceReviewIdentityAndLifecycle(t *testing.T) {
	ctx := t.Context()
	f := newReceivedFixture(t)
	db, h := f.client, f.files.hasher
	w := NewWorkspace(db, f.owner, h)
	reader := NewWorkspace(db, f.reader.ID, h)
	d := NewDiscussion(db, h)
	dir := f.roots[0]
	root := dir.QueryParent().OnlyX(ctx)
	doc := db.File.Create().SetName("budget 100%").SetParent(dir).SetOwnerID(f.owner).SetType(int(types.FileTypeFile)).SaveX(ctx)
	mine := DiscussionTarget{UserID: f.owner, FileID: doc.ID, Elements: []string{dir.Name, doc.Name}}
	share := func() DiscussionTarget {
		link, err := f.sc.Upsert(ctx, &CreateShareParams{OwnerID: f.owner, FileID: dir.ID,
			Props: &types.ShareProps{Access: types.AccessRules{f.grp: View | Comment}}})
		require.NoError(t, err)
		return DiscussionTarget{UserID: f.reader.ID, FileID: doc.ID, ShareID: link.ID, Elements: []string{doc.Name}}
	}
	a, b := share(), share()
	create := func(target DiscussionTarget, parent int) *ent.FileComment {
		t.Helper()
		item, err := d.Create(ctx, target, "private review", parent)
		require.NoError(t, err)
		return item.Record
	}
	list := func(workspace *Workspace, name string) []WorkspaceItem {
		t.Helper()
		items, page, err := workspace.List(ctx, WorkspaceReviews, name, "", 10)
		require.NoError(t, err)
		require.Empty(t, page.NextPageToken)
		return items
	}
	check := func(expected int) {
		t.Helper()
		rows := list(w, "budget")
		comments, _, err := d.List(ctx, mine, CommentListArgs{PageSize: 10})
		require.NoError(t, err)
		require.Len(t, comments, expected)
		if expected == 0 {
			require.Empty(t, rows)
			return
		}
		require.Len(t, rows, 1)
		require.Equal(t, expected, rows[0].OpenThreads)
		require.Equal(t, mine.Elements, rows[0].Path)
		var latest int64
		for _, comment := range comments {
			latest = max(latest, comment.Record.UpdatedAt)
		}
		require.Equal(t, latest, rows[0].LastThreadAt)
	}
	create(DiscussionTarget{UserID: f.owner, FileID: dir.ID, Elements: []string{dir.Name}}, 0)
	private, first, second := create(mine, 0), create(a, 0), create(b, 0)
	reply := create(mine, first.ID)
	_, err := d.Update(ctx, mine, reply.ID, 1, util.ToPtr("clarified"), nil)
	require.NoError(t, err)
	check(3)
	require.Len(t, list(w, ""), 2, "folders have their own discussions")
	require.Empty(t, list(reader, ""), "a group grant and authorship are not ownership")
	require.Zero(t, db.WorkspaceEntry.Query().CountX(ctx))
	require.ErrorIs(t, w.Update(ctx, []int{doc.ID}, WorkspaceReviews, true), ErrWorkspaceRequest)
	require.NoError(t, w.Update(ctx, []int{doc.ID}, WorkspaceStarred, true))
	require.NoError(t, w.Update(ctx, []int{doc.ID}, WorkspaceRecent, true))
	marked := list(w, "BUDGET")[0]
	require.Positive(t, marked.StarredAt)
	require.Positive(t, marked.OpenedAt)
	require.Equal(t, doc.ID, marked.File.ID)

	require.NoError(t, d.Delete(ctx, a, first.ID, 3))
	check(3) // The original was erased, but the reply still needs a decision.
	require.NoError(t, f.sc.Delete(ctx, a.ShareID))
	db.Share.UpdateOneID(b.ShareID).SetExpires(time.Now().Add(-time.Hour)).SaveX(ctx)
	db.Group.UpdateOneID(f.reader.GroupUsers).SetPermissions(&boolset.BooleanSet{}).SaveX(ctx)
	check(3)
	require.Empty(t, list(reader, ""))
	require.NoError(t, d.Delete(ctx, mine, reply.ID, 2))
	check(2)
	_, err = d.Update(ctx, mine, second.ID, 1, nil, util.ToPtr(true))
	require.NoError(t, err)
	check(1)
	_, err = d.Update(ctx, mine, private.ID, 1, nil, util.ToPtr(true))
	require.NoError(t, err)
	check(0)
	_, err = d.Update(ctx, mine, second.ID, 2, nil, util.ToPtr(false))
	require.NoError(t, err)
	check(1)
	db.File.UpdateOne(dir).SetName("trash").ClearParent().SaveX(ctx)
	require.Empty(t, list(w, ""))
	db.File.UpdateOne(dir).SetName("restored").SetParent(root).SaveX(ctx)
	mine.Elements[0] = "restored"
	check(1)
	db.File.UpdateOne(doc).SetName("relocated").SetParent(root).SaveX(ctx)
	require.Empty(t, list(w, "budget"))
	require.Equal(t, []string{"relocated"}, list(w, "relocated")[0].Path)
	db.User.UpdateOneID(f.owner).SetStatus(user.StatusInactive).SaveX(ctx)
	require.Empty(t, list(w, ""))
}

func TestWorkspaceReviewKeysetAndBatching(t *testing.T) {
	ctx := t.Context()
	f := newFileSearchFixture(t)
	w := NewWorkspace(f.client, f.owner, f.files.hasher)
	ids := make([]int, 40)
	comment := func(id int, at int64, resolved bool) {
		w.db.FileComment.Create().SetFileID(id).SetAuthorID(w.uid).SetBody("hidden body").
			SetCreatedAt(at).SetUpdatedAt(at).SetResolved(resolved).SaveX(ctx)
	}
	for i, parent := range f.roots[:40] {
		doc := w.db.File.Create().SetParent(parent).SetOwnerID(w.uid).SetName("Sales%_Q1").
			SetType(int(types.FileTypeFile)).SaveX(ctx)
		ids[i] = doc.ID
		comment(doc.ID, 100, false)
		comment(doc.ID, int64(i+1), false)
		comment(doc.ID, 1000, true)
	}
	decoy := w.db.File.Create().SetParent(f.roots[41]).SetOwnerID(w.uid).SetName("SalesFakeQ1").
		SetType(int(types.FileTypeFile)).SaveX(ctx)
	comment(decoy.ID, 101, false)
	f.driver.args = nil
	items, page, err := w.List(ctx, WorkspaceReviews, "sales%_", "", 25)
	require.NoError(t, err)
	require.Len(t, items, 25)
	require.NotEmpty(t, page.NextPageToken)
	require.LessOrEqual(t, len(f.driver.args), 7, "aggregate, files, public metadata, shares, two levels of ancestors and marks")
	for i, item := range items {
		require.Equal(t, ids[len(ids)-1-i], item.File.ID)
		require.Equal(t, 2, item.OpenThreads)
		require.EqualValues(t, 100, item.LastThreadAt)
	}
	comment(ids[39], 200, false)
	items, last, err := w.List(ctx, WorkspaceReviews, "sales%_", page.NextPageToken, 25)
	require.NoError(t, err)
	require.Empty(t, last.NextPageToken)
	require.Len(t, items, 15, "older topics must not repeat a previously returned file")
	for i, item := range items {
		require.Equal(t, ids[14-i], item.File.ID)
		require.Equal(t, 2, item.OpenThreads)
	}
	for _, view := range []string{WorkspaceRecent, WorkspaceStarred} {
		_, _, err = w.List(ctx, view, "", page.NextPageToken, 25)
		require.ErrorIs(t, err, ErrWorkspaceRequest)
	}
	_, _, err = NewWorkspace(w.db, 2, w.hasher).List(ctx, WorkspaceReviews, "", page.NextPageToken, 25)
	require.ErrorIs(t, err, ErrWorkspaceRequest)
}

func TestWorkspaceReviewsContinuePastDetachedSubtree(t *testing.T) {
	ctx := t.Context()
	w, root, folder := newWorkspaceFixture(t)
	visible := w.db.File.Create().SetName("visible").SetOwnerID(w.uid).SetParent(root).SetType(int(types.FileTypeFile)).SaveX(ctx)
	create := func(fileID int) *ent.FileCommentCreate {
		return w.db.FileComment.Create().SetFileID(fileID).SetAuthorID(w.uid).SetBody("text").SetCreatedAt(1).SetUpdatedAt(1)
	}
	create(visible.ID).SaveX(ctx)
	for batch := 0; batch < workspaceScanLimit/100; batch++ {
		files := make([]*ent.FileCreate, 100)
		for i := range files {
			files[i] = w.db.File.Create().SetName(fmt.Sprintf("hidden-%d-%d", batch, i)).
				SetOwnerID(w.uid).SetParent(folder).SetType(int(types.FileTypeFile))
		}
		comments := make([]*ent.FileCommentCreate, len(files))
		for i, doc := range w.db.File.CreateBulk(files...).SaveX(ctx) {
			comments[i] = create(doc.ID)
		}
		w.db.FileComment.CreateBulk(comments...).SaveX(ctx)
	}
	w.db.File.UpdateOne(folder).ClearParent().SetName("trash").SaveX(ctx)
	first, cursor, err := w.List(ctx, WorkspaceReviews, "", "", 10)
	require.NoError(t, err)
	require.Empty(t, first)
	require.NotEmpty(t, cursor.NextPageToken)
	second, last, err := w.List(ctx, WorkspaceReviews, "", cursor.NextPageToken, 10)
	require.NoError(t, err)
	require.Len(t, second, 1)
	require.Equal(t, visible.ID, second[0].File.ID)
	require.Empty(t, last.NextPageToken)
}
