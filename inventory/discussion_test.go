package inventory

import (
	"fmt"
	"strings"
	"sync"
	"testing"

	"github.com/cloudreve/Cloudreve/v4/ent"
	fc "github.com/cloudreve/Cloudreve/v4/ent/filecomment"
	"github.com/cloudreve/Cloudreve/v4/inventory/types"
	"github.com/cloudreve/Cloudreve/v4/pkg/util"
	"github.com/stretchr/testify/require"
)

func TestDiscussionVisibilityAndRevisions(t *testing.T) {
	ctx := t.Context()
	f := newReceivedFixture(t)
	db := f.client
	d := NewDiscussion(db, f.files.hasher)
	dir := f.roots[0]
	doc := db.File.Create().SetName("review").SetParent(dir).SetOwnerID(f.owner).SetType(int(types.FileTypeFile)).SaveX(ctx)
	sibling := db.File.Create().SetName("other").SetParent(dir).SetOwnerID(f.owner).SetType(int(types.FileTypeFile)).SaveX(ctx)
	colleague := db.User.Create().SetEmail("third@example.org").SetNick("Third").SetGroupID(f.reader.GroupUsers).SaveX(ctx)
	share := func() DiscussionTarget {
		link, err := f.sc.Upsert(ctx, &CreateShareParams{OwnerID: f.owner, FileID: dir.ID,
			Props: &types.ShareProps{Access: types.AccessRules{f.grp: View | Comment}}})
		require.NoError(t, err)
		return DiscussionTarget{UserID: f.reader.ID, FileID: doc.ID, ShareID: link.ID, Elements: []string{doc.Name}}
	}
	a, b := share(), share()
	other := DiscussionTarget{UserID: f.reader.ID, FileID: sibling.ID, ShareID: a.ShareID, Elements: []string{sibling.Name}}
	mine := DiscussionTarget{UserID: f.owner, FileID: doc.ID, Elements: []string{dir.Name, doc.Name}}
	ownerViaLink := a
	ownerViaLink.UserID = f.owner
	secondAuthor := a
	secondAuthor.UserID = colleague.ID
	create := func(target DiscussionTarget, body string, parent int) *ent.FileComment {
		t.Helper()
		created, err := d.Create(ctx, target, body, parent)
		require.NoError(t, err)
		require.True(t, created.CanEdit && created.CanDelete)
		require.Equal(t, parent == 0, created.CanResolve)
		require.Equal(t, parent == 0, created.CanReply)
		require.Equal(t, body, created.Record.Body)
		require.Equal(t, target.UserID, created.Record.Edges.Author.ID)
		require.Empty(t, created.Record.Edges.Author.Email)
		require.EqualValues(t, 1, created.Record.Revision)
		return created.Record
	}
	list := func(target DiscussionTarget, parent int, status string) []CommentResult {
		t.Helper()
		items, _, err := d.List(ctx, target, CommentListArgs{ParentID: parent, PageSize: 100, Status: status})
		require.NoError(t, err)
		return items
	}
	private := create(mine, "private", 0)
	require.Zero(t, private.ShareID)
	topic := create(a, "<b>raw text</b>\n 🙂", 0)
	create(b, "other link", 0)
	create(other, "other file", 0)
	require.Len(t, list(mine, 0, ""), 3)
	require.Len(t, list(ownerViaLink, 0, ""), 1)
	require.Len(t, list(a, 0, ""), 1)
	require.Len(t, list(b, 0, ""), 1)
	require.Len(t, list(other, 0, ""), 1)
	for _, target := range []DiscussionTarget{b, other} {
		_, _, err := d.List(ctx, target, CommentListArgs{PageSize: 1, ParentID: topic.ID})
		require.ErrorIs(t, err, ErrDiscussionDenied)
		_, err = d.Create(ctx, target, "wrong scope", topic.ID)
		require.ErrorIs(t, err, ErrDiscussionDenied)
		_, err = d.Update(ctx, target, topic.ID, 1, util.ToPtr("rewrite"), nil)
		require.ErrorIs(t, err, ErrDiscussionDenied)
		require.ErrorIs(t, d.Delete(ctx, target, topic.ID, 1), ErrDiscussionDenied)
	}
	_, err := d.Create(ctx, a, "private?", private.ID)
	require.ErrorIs(t, err, ErrDiscussionDenied)
	_, err = d.Update(ctx, mine, topic.ID, 1, util.ToPtr("imitate"), nil)
	require.ErrorIs(t, err, ErrDiscussionDenied)
	actions := list(secondAuthor, 0, "")[0]
	require.False(t, actions.CanEdit || actions.CanDelete || actions.CanResolve)
	require.True(t, actions.CanReply)
	_, err = d.Update(ctx, secondAuthor, topic.ID, 1, nil, util.ToPtr(true))
	require.ErrorIs(t, err, ErrDiscussionDenied)
	require.ErrorIs(t, d.Delete(ctx, secondAuthor, topic.ID, 1), ErrDiscussionDenied)

	reply := create(mine, "owner response", topic.ID)
	require.Equal(t, a.ShareID, reply.ShareID)
	require.Len(t, list(a, topic.ID, ""), 1)
	_, err = d.Create(ctx, a, "too deep", reply.ID)
	require.ErrorIs(t, err, ErrDiscussionDenied)
	_, err = d.Update(ctx, mine, reply.ID, 1, nil, util.ToPtr(true))
	require.ErrorIs(t, err, ErrDiscussionDenied)
	require.ErrorIs(t, d.Delete(ctx, a, topic.ID, 1), ErrDiscussionConflict)
	_, err = d.Update(ctx, a, topic.ID, 1, nil, util.ToPtr(true))
	require.ErrorIs(t, err, ErrDiscussionConflict)
	updated, err := d.Update(ctx, a, topic.ID, 2, util.ToPtr("updated"), nil)
	require.NoError(t, err)
	require.Equal(t, 1, updated.Record.ReplyCount)
	require.EqualValues(t, 3, updated.Record.Revision)
	resolved, err := d.Update(ctx, mine, topic.ID, 3, nil, util.ToPtr(true))
	require.NoError(t, err)
	require.False(t, resolved.CanReply || resolved.CanEdit)
	require.True(t, resolved.CanResolve && resolved.CanDelete)
	require.Empty(t, list(a, 0, "open"))
	require.Len(t, list(a, 0, "resolved"), 1)
	require.Len(t, list(a, 0, "all"), 1)
	_, err = d.Create(ctx, mine, "closed", topic.ID)
	require.ErrorIs(t, err, ErrDiscussionConflict)
	_, err = d.Update(ctx, a, topic.ID, 4, nil, util.ToPtr(false))
	require.NoError(t, err)
	require.NoError(t, d.Delete(ctx, a, topic.ID, 5))
	tombstone := list(a, 0, "")[0]
	require.True(t, tombstone.Record.Deleted)
	require.True(t, tombstone.CanReply && tombstone.CanResolve)
	require.False(t, tombstone.CanDelete || tombstone.CanEdit)
	require.Empty(t, tombstone.Record.Body)
	require.Equal(t, "owner response", list(a, topic.ID, "")[0].Record.Body)
	require.ErrorIs(t, d.Delete(ctx, a, reply.ID, 1), ErrDiscussionDenied)
	require.NoError(t, d.Delete(ctx, mine, reply.ID, 1))
	require.Empty(t, list(a, 0, ""))

	privateReply := create(mine, "reply", private.ID)
	require.NoError(t, d.Delete(ctx, mine, privateReply.ID, 1))
	kept := db.FileComment.GetX(ctx, private.ID)
	require.Zero(t, kept.ReplyCount)
	require.EqualValues(t, 3, kept.Revision)
	require.NoError(t, d.Delete(ctx, mine, private.ID, 3))
	require.NoError(t, f.sc.Delete(ctx, b.ShareID))
	replacement := share()
	require.Empty(t, list(replacement, 0, ""))
	require.Len(t, list(mine, 0, ""), 1)
	_, _, err = d.List(ctx, b, CommentListArgs{PageSize: 1})
	require.ErrorIs(t, err, ErrDiscussionDenied)
	require.True(t, doc.UpdatedAt.Equal(db.File.GetX(ctx, doc.ID).UpdatedAt))
}

func TestDiscussionCursorAndValidation(t *testing.T) {
	ctx := t.Context()
	w, _, folder := newWorkspaceFixture(t)
	db := w.db
	d := NewDiscussion(db, w.hasher)
	mine := DiscussionTarget{UserID: w.uid, FileID: folder.ID, Elements: []string{folder.Name}}
	for _, body := range []string{"", "\t\n　", strings.Repeat("测", 4001), "a\x00b", string([]byte{0xff})} {
		_, err := d.Create(ctx, mine, body, 0)
		require.ErrorIs(t, err, ErrDiscussionRequest)
	}
	maxText := strings.Repeat("测", 4000)
	topic, err := d.Create(ctx, mine, maxText, 0)
	require.NoError(t, err)
	require.Equal(t, maxText, topic.Record.Body)
	_, err = d.Update(ctx, mine, topic.Record.ID, 1, nil, nil)
	require.ErrorIs(t, err, ErrDiscussionRequest)
	_, err = d.Update(ctx, mine, topic.Record.ID, 1, util.ToPtr("a"), util.ToPtr(true))
	require.ErrorIs(t, err, ErrDiscussionRequest)
	_, err = d.Update(ctx, mine, topic.Record.ID, 1, util.ToPtr("  "), nil)
	require.ErrorIs(t, err, ErrDiscussionRequest)
	require.ErrorIs(t, d.Delete(ctx, mine, topic.Record.ID, 0), ErrDiscussionRequest)

	// Same microsecond for all rows, with ID as a deterministic tie breaker.
	for _, parent := range []int{0, topic.Record.ID} {
		for i := range 5 {
			db.FileComment.Create().SetAuthorID(w.uid).SetFileID(folder.ID).SetParentID(parent).
				SetBody(fmt.Sprint(i)).SetCreatedAt(topic.Record.CreatedAt).SetUpdatedAt(topic.Record.CreatedAt).SaveX(ctx)
		}
		args := CommentListArgs{ParentID: parent, PageSize: 2}
		var seen []int
		for {
			items, page, err := d.List(ctx, mine, args)
			require.NoError(t, err)
			require.LessOrEqual(t, len(items), 2)
			for _, item := range items {
				if len(seen) > 0 {
					before := seen[len(seen)-1]
					if parent == 0 {
						require.Less(t, item.Record.ID, before)
					} else {
						require.Greater(t, item.Record.ID, before)
					}
				}
				seen = append(seen, item.Record.ID)
			}
			if page.NextPageToken == "" {
				break
			}
			args.Cursor = page.NextPageToken
			wrong := args
			wrong.Status = "resolved"
			_, _, err = d.List(ctx, mine, wrong)
			require.ErrorIs(t, err, ErrDiscussionRequest)
		}
		n := 5
		if parent == 0 {
			n++
		}
		require.Len(t, seen, n)
	}
	for _, args := range []CommentListArgs{{PageSize: 1, Status: "closed"}, {PageSize: 101}, {PageSize: 1, Cursor: "bad"}, {PageSize: 0}} {
		_, _, err = d.List(ctx, mine, args)
		require.ErrorIs(t, err, ErrDiscussionRequest)
	}
}

func TestDiscussionConcurrentEditAndRollback(t *testing.T) {
	ctx := t.Context()
	w, _, folder := newWorkspaceFixture(t)
	d := NewDiscussion(w.db, w.hasher)
	mine := DiscussionTarget{UserID: w.uid, FileID: folder.ID, Elements: []string{folder.Name}}
	first, err := d.Create(ctx, mine, "initial", 0)
	require.NoError(t, err)
	id := first.Record.ID
	var wg sync.WaitGroup
	errs := make(chan error, 2)
	for _, body := range []string{"one", "two"} {
		wg.Add(1)
		go func() {
			defer wg.Done()
			_, err := d.Update(ctx, mine, id, 1, &body, nil)
			errs <- err
		}()
	}
	wg.Wait()
	close(errs)
	wins := 0
	for err := range errs {
		if err == nil {
			wins++
		} else {
			require.ErrorIs(t, err, ErrDiscussionConflict)
		}
	}
	require.Equal(t, 1, wins)
	_, err = w.db.FileComment.ExecContext(ctx, "CREATE TRIGGER reject_reply BEFORE INSERT ON file_comments BEGIN SELECT RAISE(FAIL,'write failed'); END")
	require.NoError(t, err)
	_, err = d.Create(ctx, mine, "reply", id)
	require.Error(t, err)
	current := w.db.FileComment.Query().Where(fc.ID(id)).OnlyX(ctx)
	require.EqualValues(t, 2, current.Revision)
	require.Zero(t, current.ReplyCount)
}

func TestDiscussionReplyEditUpdatesOnlyItsOwnTopic(t *testing.T) {
	ctx := t.Context()
	w, _, folder := newWorkspaceFixture(t)
	d := NewDiscussion(w.db, w.hasher)
	mine := DiscussionTarget{UserID: w.uid, FileID: folder.ID, Elements: []string{folder.Name}}
	topic, err := d.Create(ctx, mine, "draft", 0)
	require.NoError(t, err)
	id := topic.Record.ID
	reply, err := d.Create(ctx, mine, "please clarify", id)
	require.NoError(t, err)
	w.db.FileComment.UpdateOneID(id).SetUpdatedAt(1).SaveX(ctx)
	edited, err := d.Update(ctx, mine, reply.Record.ID, 1, util.ToPtr("a new issue"), nil)
	require.NoError(t, err)
	require.EqualValues(t, 2, edited.Record.Revision)
	parent := w.db.FileComment.GetX(ctx, id)
	require.EqualValues(t, 3, parent.Revision)
	require.GreaterOrEqual(t, parent.UpdatedAt, edited.Record.UpdatedAt)
	require.Equal(t, 1, parent.ReplyCount)
	_, err = d.Update(ctx, mine, id, 2, nil, util.ToPtr(true))
	require.ErrorIs(t, err, ErrDiscussionConflict)

	// A corrupted cross-scope reference must never mutate either end, even
	// when the file owner can see both records from their personal path.
	malformed := w.db.FileComment.Create().SetFileID(folder.ID).SetAuthorID(w.uid).SetParentID(id).
		SetShareID(123).SetBody("mismatched").SetCreatedAt(1).SetUpdatedAt(1).SaveX(ctx)
	_, err = d.Update(ctx, mine, malformed.ID, 1, util.ToPtr("change"), nil)
	require.ErrorIs(t, err, ErrDiscussionDenied)
	require.ErrorIs(t, d.Delete(ctx, mine, malformed.ID, 1), ErrDiscussionDenied)
	require.Equal(t, "mismatched", w.db.FileComment.GetX(ctx, malformed.ID).Body)
	require.EqualValues(t, 3, w.db.FileComment.GetX(ctx, id).Revision)

	_, err = w.db.FileComment.ExecContext(ctx, "CREATE TRIGGER reject_topic BEFORE UPDATE ON file_comments WHEN OLD.parent_id=0 BEGIN SELECT RAISE(FAIL,'write failed'); END")
	require.NoError(t, err)
	_, err = d.Update(ctx, mine, reply.Record.ID, 2, util.ToPtr("must roll back"), nil)
	require.Error(t, err)
	require.Equal(t, "a new issue", w.db.FileComment.GetX(ctx, reply.Record.ID).Body)
	require.EqualValues(t, 3, w.db.FileComment.GetX(ctx, id).Revision)
}
