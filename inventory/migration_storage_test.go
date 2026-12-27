package inventory

import (
	"path/filepath"
	"slices"
	"strings"
	"testing"

	"entgo.io/ent/dialect/sql/schema"
	"github.com/cloudreve/Cloudreve/v4/ent"
	"github.com/cloudreve/Cloudreve/v4/ent/file"
	entmigrate "github.com/cloudreve/Cloudreve/v4/ent/migrate"
	"github.com/cloudreve/Cloudreve/v4/inventory/types"
	"github.com/cloudreve/Cloudreve/v4/pkg/boolset"
	"github.com/cloudreve/Cloudreve/v4/pkg/cache"
	"github.com/cloudreve/Cloudreve/v4/pkg/logging"
	"github.com/stretchr/testify/require"
)

func TestStorageIndexesUpgrade(t *testing.T) {
	ctx := t.Context()
	db, err := ent.Open("sqlite3", filepath.Join(t.TempDir(), "storage.db")+"?_fk=1")
	require.NoError(t, err)
	t.Cleanup(func() { require.NoError(t, db.Close()) })
	legacy, err := schema.CopyTables(entmigrate.Tables)
	require.NoError(t, err)
	const byOwner, byParent = "file_owner_id_type_size_id", "file_file_children_type_id"
	for _, table := range legacy {
		if table.Name == file.Table {
			n := len(table.Indexes)
			table.Indexes = slices.DeleteFunc(table.Indexes, func(i *schema.Index) bool {
				return i.Name == byOwner || i.Name == byParent
			})
			require.Len(t, table.Indexes, n-2)
		}
	}
	require.NoError(t, entmigrate.Create(ctx, db.Schema, legacy))
	db.Setting.Create().SetName(DBVersionPrefix + "4.14.0-delighted.5").SetValue("installed").SaveX(ctx)
	db.Setting.Create().SetName(shareRecipientIndexMark).SetValue("installed").SaveX(ctx)
	group := db.Group.Create().SetName("team").SetPermissions(&boolset.BooleanSet{}).SaveX(ctx)
	owner := db.User.Create().SetGroup(group).SetNick("Owner").SetEmail("owner@example.org").SetStorage(1234).SaveX(ctx)
	root := db.File.Create().SetName("").SetOwner(owner).SetType(int(types.FileTypeFolder)).SaveX(ctx)
	doc := db.File.Create().SetName("draft").SetParent(root).SetOwner(owner).SetType(int(types.FileTypeFile)).SaveX(ctx)
	db.WorkspaceEntry.Create().SetFile(doc).SetUser(owner).SetStarredAt(1).SaveX(ctx)
	logger := logging.NewConsoleLogger(logging.LevelError)
	kv := cache.NewMemoStore("", logger)
	const version = "4.14.0-delighted.6"
	for range 2 {
		_, err = InitializeDBClient(logger, db, kv, version)
		require.NoError(t, err)
		require.False(t, needMigration(db, ctx, version))
		require.Equal(t, owner.Storage, db.User.GetX(ctx, owner.ID).Storage)
		require.Equal(t, doc.ID, db.WorkspaceEntry.Query().OnlyX(ctx).FileID)
		require.True(t, db.File.GetX(ctx, doc.ID).UpdatedAt.Equal(doc.UpdatedAt))
	}
	for index, query := range map[string]string{
		byOwner:  "SELECT id, size FROM files WHERE owner_id=? AND type=? ORDER BY size DESC, id DESC LIMIT 30",
		byParent: "SELECT id FROM files WHERE file_children=? AND type=? ORDER BY id LIMIT 30",
	} {
		rows, err := db.File.QueryContext(ctx, "EXPLAIN QUERY PLAN "+query, 1, int(types.FileTypeFile))
		require.NoError(t, err)
		var plan []string
		for rows.Next() {
			var a, b, c int
			var detail string
			require.NoError(t, rows.Scan(&a, &b, &c, &detail))
			plan = append(plan, detail)
		}
		require.NoError(t, rows.Err())
		require.NoError(t, rows.Close())
		require.Contains(t, strings.Join(plan, " "), index)
		require.NotContains(t, strings.Join(plan, " "), "TEMP B-TREE")
	}
}
