package inventory

import (
	"context"
	"testing"
	"time"

	"github.com/cloudreve/Cloudreve/v4/ent"
	"github.com/cloudreve/Cloudreve/v4/ent/user"
	"github.com/cloudreve/Cloudreve/v4/inventory/debug"
	"github.com/cloudreve/Cloudreve/v4/inventory/types"
	"github.com/cloudreve/Cloudreve/v4/pkg/boolset"
	"github.com/stretchr/testify/require"
)

func TestDiscussionCurrentAuthority(t *testing.T) {
	ctx := t.Context()
	f := newReceivedFixture(t)
	db := f.client
	d := NewDiscussion(db, f.files.hasher)
	root := f.roots[0].QueryParent().OnlyX(ctx)
	dir := f.roots[0]
	sub := db.File.Create().SetName("sub").SetParent(dir).SetOwnerID(f.owner).SetType(int(types.FileTypeFolder)).SaveX(ctx)
	doc := db.File.Create().SetName("draft").SetParent(sub).SetOwnerID(f.owner).SetType(int(types.FileTypeFile)).SaveX(ctx)
	grant := types.AccessRules{f.person: View | Comment}
	makeLink := func(src *ent.File) *ent.Share {
		s, err := f.sc.Upsert(ctx, &CreateShareParams{OwnerID: f.owner, FileID: src.ID, Props: &types.ShareProps{Access: grant}})
		require.NoError(t, err)
		return s
	}
	folder, single := makeLink(dir), makeLink(doc)
	mine := DiscussionTarget{UserID: f.owner, FileID: doc.ID, Elements: []string{dir.Name, sub.Name, doc.Name}}
	viaFolder := DiscussionTarget{UserID: f.reader.ID, FileID: doc.ID, ShareID: folder.ID, Elements: []string{sub.Name, doc.Name}}
	viaFile := DiscussionTarget{UserID: f.reader.ID, FileID: doc.ID, ShareID: single.ID, Elements: []string{doc.Name}}
	check := func(target DiscussionTarget, allowed bool) {
		t.Helper()
		called := false
		err := d.run(ctx, target, func(ctx context.Context, s *discussionScope) error {
			called = true
			require.Equal(t, true, ctx.Value(debug.SkipDbLogging{}))
			require.Equal(t, target.UserID == f.owner, s.owner)
			return nil
		})
		require.Equal(t, allowed, called)
		if allowed {
			require.NoError(t, err)
		} else {
			require.ErrorIs(t, err, ErrDiscussionDenied)
		}
	}
	check(mine, true)
	check(viaFolder, true)
	check(viaFile, true)
	check(DiscussionTarget{UserID: f.reader.ID, FileID: dir.ID, ShareID: folder.ID}, true)
	check(DiscussionTarget{UserID: f.owner, FileID: root.ID}, false)
	check(DiscussionTarget{UserID: f.reader.ID, FileID: sub.ID, ShareID: single.ID}, false)
	check(DiscussionTarget{UserID: f.reader.ID, FileID: doc.ID, Elements: mine.Elements}, false)
	check(DiscussionTarget{UserID: f.reader.ID, FileID: doc.ID, Elements: mine.Elements, ShareID: folder.ID}, false)
	check(DiscussionTarget{UserID: 0, FileID: doc.ID, Elements: viaFile.Elements, ShareID: single.ID}, false)
	check(DiscussionTarget{UserID: f.reader.ID, FileID: f.roots[1].ID, ShareID: folder.ID}, false)
	check(DiscussionTarget{UserID: f.reader.ID, FileID: doc.ID, ShareID: single.ID}, false)

	for _, restricted := range []*ent.File{dir, sub, doc} {
		db.File.UpdateOne(restricted).SetProps(&types.FileProps{Access: types.AccessRules{f.person: 15, f.grp: 31}}).SaveX(ctx)
		check(viaFolder, false)
		if restricted != dir {
			check(viaFile, false)
		}
		check(mine, true)
		db.File.UpdateOne(restricted).ClearProps().SaveX(ctx)
	}
	db.Share.UpdateOne(folder).SetProps(&types.ShareProps{Access: types.AccessRules{f.person: 15, "everyone": 31}}).SaveX(ctx)
	check(viaFolder, false)
	asOwner := viaFolder
	asOwner.UserID = f.owner
	check(asOwner, true)
	db.Share.UpdateOne(folder).SetProps(&types.ShareProps{Access: grant}).SaveX(ctx)
	db.File.UpdateOne(doc).SetName("moved").SaveX(ctx)
	replacement := db.File.Create().SetOwnerID(f.owner).SetParent(sub).SetType(doc.Type).SetName(doc.Name).SaveX(ctx)
	check(mine, false)
	check(viaFolder, false)
	check(viaFile, false)
	wrong := viaFile
	wrong.FileID = replacement.ID
	check(wrong, false)
	db.File.DeleteOne(replacement).ExecX(ctx)
	db.File.UpdateOne(doc).SetName(doc.Name).SetIsSymbolic(true).SaveX(ctx)
	check(viaFolder, false)
	check(mine, false)
	db.File.UpdateOne(doc).SetIsSymbolic(false).SaveX(ctx)
	db.File.UpdateOne(dir).SetName("trash").ClearParent().SaveX(ctx)
	check(viaFolder, false)
	check(viaFile, false)
	db.File.UpdateOne(dir).SetName(dir.Name).SetParent(root).SaveX(ctx)
	upload := db.Metadata.Create().SetName(MetadataUploadSessionID).SetFile(doc).SetValue("temporary").SaveX(ctx)
	check(mine, false)
	check(viaFolder, false)
	db.Metadata.DeleteOne(upload).ExecX(ctx)
	check(viaFolder, true)
	db.Share.UpdateOne(folder).SetExpires(time.Now().Add(-time.Hour)).SaveX(ctx)
	check(viaFolder, false)
	db.Share.UpdateOne(folder).ClearExpires().SetRemainDownloads(0).SaveX(ctx)
	check(viaFolder, false)
	db.Share.UpdateOne(folder).ClearRemainDownloads().SaveX(ctx)
	require.NoError(t, f.sc.Delete(ctx, folder.ID))
	check(viaFolder, false)
	check(asOwner, false)
	check(mine, true)
	db.User.UpdateOneID(f.owner).SetStatus(user.StatusInactive).SaveX(ctx)
	check(viaFile, false)
	check(mine, false)
}

func TestDiscussionRequiresCurrentUnlockAndPurchase(t *testing.T) {
	ctx := t.Context()
	f := newReceivedFixture(t)
	db := f.client
	d := NewDiscussion(db, f.files.hasher)
	source := f.roots[1]
	link, err := f.sc.Upsert(ctx, &CreateShareParams{OwnerID: f.owner, FileID: source.ID, Password: "access",
		Props: &types.ShareProps{Access: types.AccessRules{f.grp: View | Comment}, Price: 18}})
	require.NoError(t, err)
	target := DiscussionTarget{UserID: f.reader.ID, FileID: source.ID, ShareID: link.ID, Password: "access"}
	check := func(allow bool) {
		t.Helper()
		err := d.run(ctx, target, func(context.Context, *discussionScope) error { return nil })
		if allow {
			require.NoError(t, err)
		} else {
			require.ErrorIs(t, err, ErrDiscussionDenied)
		}
	}
	check(false)
	require.Zero(t, db.Purchase.Query().CountX(ctx))
	purchase := db.Purchase.Create().SetBuyer(f.reader.ID).SetLink(link.ID).SetPaid(false).SetSeller(f.owner).SetCost(18).SaveX(ctx)
	check(false)
	db.Purchase.UpdateOne(purchase).SetPaid(true).SaveX(ctx)
	check(true)
	target.Password = "wrong"
	check(false)
	target.UserID = f.owner
	check(false)
	target.Password = "access"
	check(true)
	target.UserID = f.reader.ID
	db.Purchase.DeleteOne(purchase).ExecX(ctx)
	check(false)
	db.Group.UpdateOneID(f.reader.GroupUsers).SetSettings(&types.GroupSetting{FreeShares: true}).SaveX(ctx)
	check(true)
	db.Group.UpdateOneID(f.reader.GroupUsers).SetPermissions(&boolset.BooleanSet{}).SaveX(ctx)
	check(false)
	movedGroup := db.Group.Create().SetName("moved").SetSettings(&types.GroupSetting{FreeShares: true}).
		SetPermissions(&boolset.BooleanSet{0xff}).SaveX(ctx)
	db.User.UpdateOne(f.reader).SetGroup(movedGroup).SaveX(ctx)
	check(false)
	unchanged := db.Share.GetX(ctx, link.ID)
	require.Zero(t, unchanged.Views)
	require.Zero(t, unchanged.Downloads)
}
