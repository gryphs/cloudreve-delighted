package inventory

import (
	"fmt"
	"strings"
	"testing"
	"time"

	"github.com/cloudreve/Cloudreve/v4/ent"
	"github.com/cloudreve/Cloudreve/v4/ent/user"
	"github.com/cloudreve/Cloudreve/v4/inventory/types"
	"github.com/cloudreve/Cloudreve/v4/pkg/boolset"
	"github.com/cloudreve/Cloudreve/v4/pkg/conf"
	"github.com/cloudreve/Cloudreve/v4/pkg/hashid"
	"github.com/stretchr/testify/require"
)

type receivedFixture struct {
	*fileSearchFixture
	sc          ShareClient
	reader      *ent.User
	person, grp string
}

func newReceivedFixture(t *testing.T) *receivedFixture {
	t.Helper()
	f := newFileSearchFixture(t)
	u := f.client.User.Query().Where(user.Email("other@example.com")).OnlyX(t.Context())
	h := f.files.hasher
	permissions := &boolset.BooleanSet{}
	boolset.Set(types.GroupPermissionShareDownload, true, permissions)
	f.client.Group.UpdateOneID(u.GroupUsers).SetPermissions(permissions).SaveX(t.Context())
	return &receivedFixture{fileSearchFixture: f, reader: u, sc: NewShareClient(f.client, conf.SQLiteDB, h),
		person: hashid.EncodeUserID(h, u.ID), grp: "group:" + hashid.EncodeGroupID(h, u.GroupUsers)}
}

func (f *receivedFixture) send(t *testing.T, source *ent.File, rules types.AccessRules) *ent.Share {
	t.Helper()
	link, err := f.sc.Upsert(t.Context(), &CreateShareParams{
		OwnerID: source.OwnerID, FileID: source.ID, Props: &types.ShareProps{Access: rules, Note: "private", Price: 42},
	})
	require.NoError(t, err)
	return link
}

func (f *receivedFixture) list(t *testing.T, name string) []ReceivedShare {
	t.Helper()
	items, _, err := f.sc.ListReceived(t.Context(), f.reader.ID, name, "", 30)
	require.NoError(t, err)
	return items
}

func TestReceivedShareCurrentAccess(t *testing.T) {
	ctx := t.Context()
	f := newReceivedFixture(t)
	db := f.client
	folder := f.roots[0]
	doc := db.File.Create().SetOwnerID(f.owner).SetParent(folder).SetType(int(types.FileTypeFile)).SetName("Sales%_Q1").SaveX(ctx)
	f.send(t, doc, nil)
	f.send(t, doc, types.AccessRules{"guest": View, "everyone": View})
	// Legacy edits or a stale index must not expose a generic grant.
	stale := f.send(t, doc, types.AccessRules{f.person: View})
	db.Share.UpdateOne(stale).SetProps(&types.ShareProps{Access: types.AccessRules{"everyone": View}}).SaveX(ctx)
	f.send(t, doc, types.AccessRules{f.person: 0, f.grp: View, "everyone": View})
	require.Empty(t, f.list(t, ""))

	groupLink := f.send(t, folder, types.AccessRules{f.grp: View | Create | Remove})
	direct := f.send(t, doc, types.AccessRules{f.person: 15, f.grp: View})
	items := f.list(t, "")
	require.Len(t, items, 2)
	require.Equal(t, direct.ID, items[0].ID)
	require.Equal(t, "user", items[0].Via)
	require.Equal(t, View|Modify, items[0].AccessMask)
	require.Equal(t, groupLink.ID, items[1].ID)
	require.Equal(t, "group", items[1].Via)
	require.Equal(t, View|Create|Remove, items[1].AccessMask)
	require.Len(t, f.list(t, "sales%_"), 1)
	require.Len(t, f.list(t, "%"), 1)
	self, _, err := f.sc.ListReceived(ctx, f.owner, "", "", 30)
	require.NoError(t, err)
	require.Empty(t, self)

	db.File.UpdateOne(folder).SetProps(&types.FileProps{Access: types.AccessRules{f.person: View}}).SaveX(ctx)
	items = f.list(t, "")
	require.Len(t, items, 2)
	require.Equal(t, View, items[0].AccessMask)
	require.Equal(t, View, items[1].AccessMask)
	db.File.UpdateOne(folder).SetProps(&types.FileProps{Access: types.AccessRules{f.person: 0, "everyone": View}}).SaveX(ctx)
	require.Empty(t, f.list(t, ""))
	db.File.UpdateOne(folder).ClearProps().SaveX(ctx)
	db.File.UpdateOne(doc).SetProps(&types.FileProps{Access: types.AccessRules{f.person: 0, f.grp: View}}).SaveX(ctx)
	require.Len(t, f.list(t, ""), 1)
	db.File.UpdateOne(doc).ClearProps().SaveX(ctx)
	db.Share.UpdateOne(direct).SetPassword("secret").SaveX(ctx)
	items = f.list(t, "")
	require.Len(t, items, 2)
	require.True(t, items[0].PasswordProtected)
	require.Empty(t, items[0].Name)
	require.Nil(t, items[0].SourceType)
	require.Zero(t, items[0].Price)
	require.Empty(t, f.list(t, "Sales"))
	current := db.Share.GetX(ctx, direct.ID)
	require.Zero(t, current.Views)
	require.Zero(t, current.Downloads)
	require.Zero(t, db.Purchase.Query().CountX(ctx))

	next := db.Group.Create().SetName("new group").SetPermissions(&boolset.BooleanSet{}).SaveX(ctx)
	db.User.UpdateOne(f.reader).SetGroup(next).SaveX(ctx)
	require.Empty(t, f.list(t, ""), "group cannot access shared links")
	permissions := &boolset.BooleanSet{}
	boolset.Set(types.GroupPermissionShareDownload, true, permissions)
	db.Group.UpdateOne(next).SetPermissions(permissions).SaveX(ctx)
	items = f.list(t, "")
	require.Len(t, items, 1)
	require.Equal(t, direct.ID, items[0].ID)
	require.NoError(t, f.sc.Delete(ctx, direct.ID))
	require.Empty(t, f.list(t, ""))
}

func TestReceivedShareAvailability(t *testing.T) {
	ctx := t.Context()
	f := newReceivedFixture(t)
	db := f.client
	folder := f.roots[0]
	root := folder.QueryParent().OnlyX(ctx)
	nested := db.File.Create().SetParent(folder).SetName("inside").SetOwnerID(f.owner).SetType(int(types.FileTypeFolder)).SaveX(ctx)
	source := db.File.Create().SetParent(nested).SetName("original").SetOwnerID(f.owner).SetType(int(types.FileTypeFile)).SaveX(ctx)
	link := f.send(t, source, types.AccessRules{f.person: View})
	db.File.UpdateOne(folder).ClearParent().SetName("trash").SaveX(ctx)
	require.Empty(t, f.list(t, ""))
	db.File.UpdateOne(folder).SetParent(root).SetName("restored").SaveX(ctx)
	db.File.UpdateOne(source).SetName("renamed").SaveX(ctx)
	items := f.list(t, "")
	require.Len(t, items, 1)
	require.Equal(t, "renamed", items[0].Name)
	db.File.UpdateOne(nested).SetIsSymbolic(true).SaveX(ctx)
	require.Empty(t, f.list(t, ""))
	db.File.UpdateOne(nested).SetIsSymbolic(false).SetParent(nested).SaveX(ctx)
	require.Empty(t, f.list(t, ""))
	db.File.UpdateOne(nested).SetParent(folder).SetOwner(f.reader).SaveX(ctx)
	require.Empty(t, f.list(t, ""))
	db.File.UpdateOne(nested).SetOwnerID(f.owner).SaveX(ctx)
	db.File.UpdateOne(source).SetOwner(f.reader).SaveX(ctx)
	require.Empty(t, f.list(t, ""))
	db.File.UpdateOne(source).SetOwnerID(f.owner).SaveX(ctx)
	upload := db.Metadata.Create().SetName(MetadataUploadSessionID).SetFile(source).SetValue("temporary").SaveX(ctx)
	require.Empty(t, f.list(t, ""))
	db.Metadata.DeleteOne(upload).ExecX(ctx)
	db.Share.UpdateOne(link).SetExpires(time.Now().Add(-time.Hour)).SaveX(ctx)
	require.Empty(t, f.list(t, ""))
	db.Share.UpdateOne(link).ClearExpires().SetRemainDownloads(0).SaveX(ctx)
	require.Empty(t, f.list(t, ""))
	db.Share.UpdateOne(link).SetRemainDownloads(1).SaveX(ctx)
	require.Len(t, f.list(t, ""), 1)
	db.User.UpdateOneID(f.owner).SetStatus(user.StatusManualBanned).SaveX(ctx)
	require.Empty(t, f.list(t, ""))
	db.User.UpdateOneID(f.owner).SetStatus(user.StatusActive).SaveX(ctx)
	db.User.UpdateOne(f.reader).SetStatus(user.StatusInactive).SaveX(ctx)
	require.Empty(t, f.list(t, ""))
}

func TestReceivedShareBatchingAndCursor(t *testing.T) {
	ctx := t.Context()
	f := newReceivedFixture(t)
	db := f.client
	var ids []int
	for i, folder := range f.roots[:40] {
		doc := db.File.Create().SetName(fmt.Sprintf("document-%02d", i)).SetType(int(types.FileTypeFile)).
			SetParent(folder).SetOwnerID(f.owner).SaveX(ctx)
		link := f.send(t, doc, types.AccessRules{f.person: View, f.grp: View})
		ids = append(ids, link.ID)
	}
	f.driver.args = nil
	items, page, err := f.sc.ListReceived(ctx, f.reader.ID, "", "", 25)
	require.NoError(t, err)
	require.LessOrEqual(t, len(f.driver.args), 9, "user/group, two recipient scans, shares, owners, files and one query per ancestor level")
	require.Len(t, items, 25)
	require.NotEmpty(t, page.NextPageToken)
	for i, item := range items {
		require.Equal(t, ids[39-i], item.ID)
	}
	_, err = pageTokenFromString(page.NextPageToken, f.files.hasher, hashid.ShareID)
	require.Error(t, err, "a cursor must not contain a usable link ID")
	f.send(t, f.roots[45], types.AccessRules{f.person: View})
	require.NoError(t, f.sc.Delete(ctx, items[24].ID))
	items, last, err := f.sc.ListReceived(ctx, f.reader.ID, "", page.NextPageToken, 25)
	require.NoError(t, err)
	require.Len(t, items, 15)
	require.Empty(t, last.NextPageToken)
	for i, item := range items {
		require.Equal(t, ids[14-i], item.ID)
	}
	for _, test := range []struct {
		uid          int
		name, cursor string
		size         int
	}{
		{f.owner, "", page.NextPageToken, 25}, {0, "", "", 25}, {f.reader.ID, "", "invalid", 25},
		{f.reader.ID, "", "", 101}, {f.reader.ID, "", "", 0}, {f.reader.ID, strings.Repeat("a", 256), "", 1},
	} {
		_, _, err = f.sc.ListReceived(ctx, test.uid, test.name, test.cursor, test.size)
		require.ErrorIs(t, err, ErrReceivedShareRequest)
	}
}

func TestReceivedShareScanLimit(t *testing.T) {
	ctx := t.Context()
	f := newReceivedFixture(t)
	db := f.client
	visible := f.send(t, f.roots[1], types.AccessRules{f.person: View})
	for range 5 {
		var links []*ent.ShareCreate
		for range receivedScanLimit / 5 {
			links = append(links, db.Share.Create().SetUserID(f.owner).SetFile(f.roots[0]).
				SetProps(&types.ShareProps{Access: types.AccessRules{f.person: 0, f.grp: View}}))
		}
		db.Share.CreateBulk(links...).SaveX(ctx)
	}
	require.NoError(t, backfillShareRecipients(ctx, db))
	items, page, err := f.sc.ListReceived(ctx, f.reader.ID, "", "", 30)
	require.NoError(t, err)
	require.Empty(t, items)
	require.NotEmpty(t, page.NextPageToken)
	items, last, err := f.sc.ListReceived(ctx, f.reader.ID, "", page.NextPageToken, 30)
	require.NoError(t, err)
	require.Len(t, items, 1)
	require.Equal(t, visible.ID, items[0].ID)
	require.Empty(t, last.NextPageToken)
}
