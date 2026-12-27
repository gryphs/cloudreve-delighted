package inventory

import (
	"path/filepath"
	"testing"

	"entgo.io/ent/dialect/sql/schema"
	"github.com/cloudreve/Cloudreve/v4/ent"
	entmigrate "github.com/cloudreve/Cloudreve/v4/ent/migrate"
	"github.com/cloudreve/Cloudreve/v4/ent/workspaceentry"
	"github.com/cloudreve/Cloudreve/v4/inventory/types"
	"github.com/cloudreve/Cloudreve/v4/pkg/boolset"
	"github.com/cloudreve/Cloudreve/v4/pkg/cache"
	"github.com/cloudreve/Cloudreve/v4/pkg/logging"
	"github.com/stretchr/testify/require"
)

func TestWorkspaceSchemaUpgrade(t *testing.T) {
	ctx := t.Context()
	client, err := ent.Open("sqlite3", filepath.Join(t.TempDir(), "upgrade.db"))
	require.NoError(t, err)
	t.Cleanup(func() { require.NoError(t, client.Close()) })

	// Reproduce a Delighted database without the workspace table.
	legacy := make([]*schema.Table, 0, len(entmigrate.Tables))
	for _, table := range entmigrate.Tables {
		if table.Name != workspaceentry.Table {
			legacy = append(legacy, table)
		}
	}
	legacy, err = schema.CopyTables(legacy)
	require.NoError(t, err)
	require.NoError(t, entmigrate.Create(ctx, client.Schema, legacy))
	client.Setting.Create().SetName(DBVersionPrefix + "4.14.0-delighted.2").SetValue("installed").SaveX(ctx)
	group := client.Group.Create().SetName("Existing group").SetPermissions(&boolset.BooleanSet{}).SaveX(ctx)
	owner := client.User.Create().SetEmail("owner@example.org").SetNick("Owner").
		SetGroupID(group.ID).SetStorage(25).SetCredits(50).SaveX(ctx)
	root := client.File.Create().SetName(RootFolderName).SetOwner(owner).SetType(int(types.FileTypeFolder)).SaveX(ctx)
	doc := client.File.Create().SetName("report").SetOwner(owner).SetParent(root).
		SetType(int(types.FileTypeFile)).SetSize(25).SaveX(ctx)

	const version = "4.14.0-delighted.3"
	logger := logging.NewConsoleLogger(logging.LevelError)
	kv := cache.NewMemoStore("", logger)
	require.True(t, needMigration(client, ctx, version))
	_, err = InitializeDBClient(logger, client, kv, version)
	require.NoError(t, err)
	require.False(t, needMigration(client, ctx, version))
	entry := client.WorkspaceEntry.Create().SetUser(owner).SetFile(doc).SetStarredAt(1).SaveX(ctx)
	_, err = client.WorkspaceEntry.Create().SetUser(owner).SetFile(doc).Save(ctx)
	require.True(t, ent.IsConstraintError(err))

	require.NoError(t, client.Schema.Create(ctx))
	_, err = InitializeDBClient(logger, client, kv, version)
	require.NoError(t, err)
	require.Equal(t, int64(1), client.WorkspaceEntry.GetX(ctx, entry.ID).StarredAt)
	current := client.User.GetX(ctx, owner.ID)
	require.Equal(t, owner.Credits, current.Credits)
	require.Equal(t, owner.Storage, current.Storage)
	require.True(t, doc.UpdatedAt.Equal(client.File.GetX(ctx, doc.ID).UpdatedAt))

	// A soft deletion is a move, but a permanent removal must purge private marks.
	client.File.UpdateOne(doc).ClearParent().SaveX(ctx)
	require.Equal(t, 1, client.WorkspaceEntry.Query().CountX(ctx))
	require.NoError(t, client.File.DeleteOne(doc).Exec(ctx))
	require.Zero(t, client.WorkspaceEntry.Query().CountX(ctx))
}
