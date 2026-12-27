package inventory

import (
	"fmt"
	"path/filepath"
	"testing"
	"time"

	"entgo.io/ent/dialect/sql/schema"
	"github.com/cloudreve/Cloudreve/v4/ent"
	entmigrate "github.com/cloudreve/Cloudreve/v4/ent/migrate"
	entschema "github.com/cloudreve/Cloudreve/v4/ent/schema"
	"github.com/cloudreve/Cloudreve/v4/ent/setting"
	sr "github.com/cloudreve/Cloudreve/v4/ent/sharerecipient"
	"github.com/cloudreve/Cloudreve/v4/inventory/types"
	"github.com/cloudreve/Cloudreve/v4/pkg/cache"
	"github.com/cloudreve/Cloudreve/v4/pkg/conf"
	"github.com/cloudreve/Cloudreve/v4/pkg/hashid"
	"github.com/cloudreve/Cloudreve/v4/pkg/logging"
	"github.com/stretchr/testify/require"
)

func TestShareRecipientUpgrade(t *testing.T) {
	ctx := t.Context()
	db, err := ent.Open("sqlite3", filepath.Join(t.TempDir(), "upgrade.db")+"?_fk=1")
	require.NoError(t, err)
	t.Cleanup(func() { require.NoError(t, db.Close()) })
	var legacy []*schema.Table
	for _, table := range entmigrate.Tables {
		if table.Name != sr.Table {
			legacy = append(legacy, table)
		}
	}
	legacy, err = schema.CopyTables(legacy)
	require.NoError(t, err)
	require.NoError(t, entmigrate.Create(ctx, db.Schema, legacy))
	db.Setting.Create().SetName(DBVersionPrefix + "4.14.0-delighted.3").SetValue("installed").SaveX(ctx)
	// More than one read and insert batch. Keys differing only in case
	// must not collide in a unique database index.
	rules := types.AccessRules{"abcd": View, "Abcd": View, "group:abcd": View | Create, "guest": View, "everyone": View, "denied": 0}
	const count = 140
	var links []*ent.ShareCreate
	for i := range count {
		links = append(links, db.Share.Create().SetPassword("x").SetViews(7).SetDownloads(3).
			SetProps(&types.ShareProps{Access: rules, Note: fmt.Sprintf("private-%d", i)}))
	}
	first := db.Share.CreateBulk(links...).SaveX(ctx)[0]
	db.Share.Create().SetDeletedAt(time.Now()).SetProps(&types.ShareProps{Access: rules}).SaveX(ctx)
	db.Share.Create().SaveX(ctx)
	logger := logging.NewConsoleLogger(logging.LevelError)
	kv := cache.NewMemoStore("", logger)
	const version = "4.14.0-delighted.4"
	_, err = db.Setting.ExecContext(ctx, "CREATE TRIGGER fail_version BEFORE INSERT ON settings WHEN NEW.name = '"+DBVersionPrefix+version+"' BEGIN SELECT RAISE(FAIL, 'version failed'); END")
	require.NoError(t, err)
	_, err = InitializeDBClient(logger, db, kv, version)
	require.ErrorContains(t, err, "version failed")
	require.True(t, needMigration(db, ctx, version))
	require.True(t, db.Setting.Query().Where(setting.Name(shareRecipientIndexMark)).ExistX(ctx))
	originalIndexID := db.ShareRecipient.Query().Order(ent.Asc(sr.FieldID)).FirstX(ctx).ID
	_, err = db.Setting.ExecContext(ctx, "DROP TRIGGER fail_version")
	require.NoError(t, err)
	_, err = InitializeDBClient(logger, db, kv, version)
	require.NoError(t, err)
	require.Equal(t, originalIndexID, db.ShareRecipient.Query().Order(ent.Asc(sr.FieldID)).FirstX(ctx).ID)
	require.False(t, needMigration(db, ctx, version))
	require.Equal(t, 3*count, db.ShareRecipient.Query().CountX(ctx))
	require.Equal(t, count, db.ShareRecipient.Query().Where(sr.Recipient([]byte("abcd"))).CountX(ctx))
	_, err = db.ShareRecipient.Create().SetShareID(first.ID).SetRecipient([]byte("abcd")).Save(ctx)
	require.True(t, ent.IsConstraintError(err))

	db.ShareRecipient.Delete().Where(sr.ShareID(first.ID)).ExecX(ctx)
	require.NoError(t, backfillShareRecipients(ctx, db))
	require.NoError(t, backfillShareRecipients(ctx, db))
	require.Equal(t, 3*count, db.ShareRecipient.Query().CountX(ctx))
	current := db.Share.GetX(ctx, first.ID)
	require.Equal(t, first.Props, current.Props)
	require.True(t, first.UpdatedAt.Equal(current.UpdatedAt))
	require.Equal(t, 7, current.Views)
	require.Equal(t, 3, current.Downloads)
	require.Equal(t, "x", current.Password)
	db.Share.DeleteOne(first).ExecX(entschema.SkipSoftDelete(ctx))
	require.Zero(t, db.ShareRecipient.Query().Where(sr.ShareID(first.ID)).CountX(ctx))
}

func TestShareRecipientWriteAndRevocation(t *testing.T) {
	ctx := t.Context()
	db, fc, owner, _ := newFileDeleteTestClient(t)
	h, err := hashid.New("recipient-test")
	require.NoError(t, err)
	sc := NewShareClient(db, conf.SQLiteDB, h)
	root := db.File.Create().SetName("").SetOwner(owner).SetType(int(types.FileTypeFolder)).SaveX(ctx)
	doc := db.File.Create().SetParent(root).SetName("doc").SetOwner(owner).SetType(int(types.FileTypeFile)).SaveX(ctx)
	person, grp := hashid.EncodeUserID(h, 9), "group:"+hashid.EncodeGroupID(h, 1)
	create := func() *ent.Share {
		link, err := sc.Upsert(ctx, &CreateShareParams{
			OwnerID: owner.ID, FileID: doc.ID, Password: "original",
			Props: &types.ShareProps{Access: types.AccessRules{person: View, grp: View, "guest": View, "everyone": View}},
		})
		require.NoError(t, err)
		require.Equal(t, 2, link.QueryRecipients().CountX(ctx))
		return link
	}
	link := create()
	updated, err := sc.Upsert(ctx, &CreateShareParams{Existed: link, Props: &types.ShareProps{Access: types.AccessRules{person: 0, grp: View}}})
	require.NoError(t, err)
	require.Equal(t, "original", updated.Password)
	require.Equal(t, []byte(grp), updated.QueryRecipients().OnlyX(ctx).Recipient)
	_, err = sc.Upsert(ctx, &CreateShareParams{Existed: updated, Props: &types.ShareProps{Access: types.AccessRules{"everyone": View}}})
	require.NoError(t, err)
	require.Zero(t, link.QueryRecipients().CountX(ctx))

	a, b, c, d := create(), create(), create(), create()
	require.NoError(t, sc.DeleteBatchByUserID(ctx, owner.ID+1, []int{a.ID}))
	require.Equal(t, 2, a.QueryRecipients().CountX(ctx))
	require.NoError(t, sc.DeleteBatchByUserID(ctx, owner.ID, []int{a.ID}))
	require.Zero(t, a.QueryRecipients().CountX(ctx))
	require.NoError(t, sc.DeleteBatch(ctx, []int{b.ID}))
	require.NoError(t, sc.Delete(ctx, c.ID))
	require.True(t, ent.IsNotFound(sc.Delete(ctx, c.ID)))
	_, err = sc.Upsert(ctx, &CreateShareParams{Existed: c, Props: link.Props})
	require.True(t, ent.IsNotFound(err))
	require.Equal(t, 2, db.ShareRecipient.Query().CountX(ctx))
	require.Equal(t, 2, d.QueryRecipients().CountX(ctx))
	_, _, err = fc.Delete(ctx, root.QueryChildren().WithEntities().AllX(ctx), nil)
	require.NoError(t, err)
	require.Zero(t, db.ShareRecipient.Query().CountX(ctx))
}

func TestShareRecipientFailureRollsBack(t *testing.T) {
	ctx := t.Context()
	db, _, owner, _ := newFileDeleteTestClient(t)
	h, err := hashid.New("recipient-rollback")
	require.NoError(t, err)
	sc := NewShareClient(db, conf.SQLiteDB, h)
	doc := db.File.Create().SetName("doc").SetOwner(owner).SetType(int(types.FileTypeFile)).SaveX(ctx)
	params := &CreateShareParams{OwnerID: owner.ID, FileID: doc.ID, Props: &types.ShareProps{Access: types.AccessRules{"abcd": View}}}
	link, err := sc.Upsert(ctx, params)
	require.NoError(t, err)
	_, err = db.ShareRecipient.ExecContext(ctx, "CREATE TRIGGER fail_index BEFORE INSERT ON share_recipients BEGIN SELECT RAISE(FAIL, 'index failed'); END")
	require.NoError(t, err)
	params.Props = &types.ShareProps{Access: types.AccessRules{"other": View}}
	_, err = sc.Upsert(ctx, params)
	require.Error(t, err)
	params.Existed = link
	_, err = sc.Upsert(ctx, params)
	require.Error(t, err)
	require.Equal(t, link.Props, db.Share.Query().OnlyX(ctx).Props)
	require.Equal(t, []byte("abcd"), db.ShareRecipient.Query().OnlyX(ctx).Recipient)
}
