package inventory

import (
	"testing"

	"github.com/cloudreve/Cloudreve/v4/ent"
	"github.com/cloudreve/Cloudreve/v4/inventory/types"
	"github.com/stretchr/testify/require"
)

func TestTrashTransitionsRequireTheSameEntry(t *testing.T) {
	ctx := t.Context()
	db, fc, owner, _ := newFileDeleteTestClient(t)
	root := db.File.Create().SetName("").SetType(int(types.FileTypeFolder)).SetOwner(owner).SaveX(ctx)
	dir := db.File.Create().SetName("folder").SetType(int(types.FileTypeFolder)).SetOwner(owner).SetParent(root).SaveX(ctx)
	create := func(parent *ent.File, name string) *ent.File {
		return db.File.Create().SetName(name).SetType(int(types.FileTypeFile)).SetOwner(owner).SetParent(parent).SaveX(ctx)
	}
	doc := create(dir, "draft")
	_, err := fc.SoftDelete(ctx, root)
	require.Error(t, err)
	moved := db.File.UpdateOne(doc).SetParent(root).SaveX(ctx)
	_, err = fc.SoftDelete(ctx, doc)
	require.True(t, ent.IsNotFound(err))
	name, err := fc.SoftDelete(ctx, moved)
	require.NoError(t, err)
	first := db.File.GetX(ctx, doc.ID)
	require.Equal(t, name, first.Name)
	require.Zero(t, first.FileChildren)
	_, err = fc.SoftDelete(ctx, moved)
	require.True(t, ent.IsNotFound(err))
	replacement := create(root, doc.Name)
	require.True(t, ent.IsConstraintError(fc.RestoreFile(ctx, first, root, doc.Name)))
	require.Equal(t, name, db.File.GetX(ctx, doc.ID).Name)
	require.Equal(t, replacement.Name, db.File.GetX(ctx, replacement.ID).Name)

	// A file at the destination may legitimately have the temporary UUID as
	// its own name. Only a collision with the original name is relevant.
	create(dir, name)
	require.NoError(t, fc.RestoreFile(ctx, first, dir, doc.Name))
	back := db.File.GetX(ctx, doc.ID)
	require.Equal(t, doc.Name, back.Name)
	require.Equal(t, dir.ID, back.FileChildren)
	second, err := fc.SoftDelete(ctx, back)
	require.NoError(t, err)
	require.NotEqual(t, second, first.Name)
	require.True(t, ent.IsNotFound(fc.RestoreFile(ctx, first, dir, doc.Name)))
	require.Equal(t, second, db.File.GetX(ctx, doc.ID).Name)
	other := db.User.Create().SetGroupID(owner.GroupUsers).SetEmail("other@example.org").SetNick("other").SaveX(ctx)
	foreign := db.File.Create().SetName("").SetOwner(other).SetType(int(types.FileTypeFolder)).SaveX(ctx)
	require.Error(t, fc.RestoreFile(ctx, db.File.GetX(ctx, doc.ID), foreign, doc.Name))
}
