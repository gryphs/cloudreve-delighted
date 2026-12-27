package inventory

import (
	"encoding/json"
	"path/filepath"
	"testing"

	"entgo.io/ent/dialect/sql/schema"
	"github.com/cloudreve/Cloudreve/v4/ent"
	"github.com/cloudreve/Cloudreve/v4/ent/filecomment"
	entmigrate "github.com/cloudreve/Cloudreve/v4/ent/migrate"
	entschema "github.com/cloudreve/Cloudreve/v4/ent/schema"
	"github.com/cloudreve/Cloudreve/v4/inventory/types"
	"github.com/cloudreve/Cloudreve/v4/pkg/boolset"
	"github.com/cloudreve/Cloudreve/v4/pkg/cache"
	"github.com/cloudreve/Cloudreve/v4/pkg/logging"
	"github.com/stretchr/testify/require"
)

func TestDiscussionUpgradeAndCleanup(t *testing.T) {
	ctx := t.Context()
	db, err := ent.Open("sqlite3", filepath.Join(t.TempDir(), "discussion.db")+"?_fk=1")
	require.NoError(t, err)
	t.Cleanup(func() { require.NoError(t, db.Close()) })
	var legacy []*schema.Table
	for _, table := range entmigrate.Tables {
		if table.Name != filecomment.Table {
			legacy = append(legacy, table)
		}
	}
	legacy, err = schema.CopyTables(legacy)
	require.NoError(t, err)
	require.NoError(t, entmigrate.Create(ctx, db.Schema, legacy))
	db.Setting.Create().SetName(DBVersionPrefix + "4.14.0-delighted.4").SetValue("installed").SaveX(ctx)
	db.Setting.Create().SetName(shareRecipientIndexMark).SetValue("installed").SaveX(ctx)
	group := db.Group.Create().SetName("team").SetPermissions(&boolset.BooleanSet{}).SaveX(ctx)
	owner := db.User.Create().SetGroup(group).SetNick("Owner").SetEmail("owner@example.org").SaveX(ctx)
	actor := db.User.Create().SetGroup(group).SetNick("Author").SetEmail("author@example.org").SaveX(ctx)
	root := db.File.Create().SetName("").SetOwner(owner).SetType(int(types.FileTypeFolder)).SaveX(ctx)
	doc := db.File.Create().SetName("draft").SetParent(root).SetOwner(owner).SetType(int(types.FileTypeFile)).SaveX(ctx)
	link := db.Share.Create().SetFile(doc).SetUser(owner).SetProps(&types.ShareProps{Access: types.AccessRules{"everyone": 15}}).SaveX(ctx)
	db.WorkspaceEntry.Create().SetFile(doc).SetUser(owner).SetStarredAt(1).SaveX(ctx)
	logger := logging.NewConsoleLogger(logging.LevelError)
	kv := cache.NewMemoStore("", logger)
	const version = "4.14.0-delighted.5"
	_, err = InitializeDBClient(logger, db, kv, version)
	require.NoError(t, err)
	require.False(t, needMigration(db, ctx, version))
	require.Equal(t, link.Props, db.Share.GetX(ctx, link.ID).Props)
	require.Equal(t, 1, db.WorkspaceEntry.Query().CountX(ctx))
	require.Zero(t, db.FileComment.Query().CountX(ctx))
	comment := db.FileComment.Create().SetFile(doc).SetAuthor(actor).SetShareID(link.ID).
		SetBody("confidential feedback").SetCreatedAt(1234).SetUpdatedAt(1234).SaveX(ctx)
	raw, err := json.Marshal(comment)
	require.NoError(t, err)
	require.NotContains(t, string(raw), "confidential")
	require.NotContains(t, comment.String(), "confidential")
	require.NoError(t, db.Schema.Create(ctx))
	_, err = InitializeDBClient(logger, db, kv, version)
	require.NoError(t, err)
	require.Equal(t, comment.Body, db.FileComment.GetX(ctx, comment.ID).Body)
	db.User.DeleteOne(actor).ExecX(entschema.SkipSoftDelete(ctx))
	db.Share.DeleteOne(link).ExecX(entschema.SkipSoftDelete(ctx))
	kept := db.FileComment.GetX(ctx, comment.ID)
	require.Zero(t, kept.AuthorID)
	require.Equal(t, link.ID, kept.ShareID)
	require.True(t, db.File.GetX(ctx, doc.ID).UpdatedAt.Equal(doc.UpdatedAt))
	db.File.DeleteOne(doc).ExecX(ctx)
	require.Zero(t, db.FileComment.Query().CountX(ctx))
}
