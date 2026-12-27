package dbfs

import (
	"context"
	"testing"
	"time"

	"github.com/cloudreve/Cloudreve/v4/ent"
	"github.com/cloudreve/Cloudreve/v4/ent/file"
	"github.com/cloudreve/Cloudreve/v4/inventory"
	"github.com/cloudreve/Cloudreve/v4/inventory/types"
	"github.com/cloudreve/Cloudreve/v4/pkg/cache"
	"github.com/cloudreve/Cloudreve/v4/pkg/filemanager/fs"
	"github.com/cloudreve/Cloudreve/v4/pkg/hashid"
	"github.com/cloudreve/Cloudreve/v4/pkg/serializer"
	"github.com/gofrs/uuid"
	"github.com/stretchr/testify/require"
)

type identityFixture struct {
	*recoveryFixture
	original, replacement *ent.File
	old, current          *ent.Entity
	uri                   *fs.URI
}

// A real copy shares both entity IDs. Neither the previous version nor the
// existence of an old entity is proof of the identity of the selected file.
func newIdentityFixture(t *testing.T) *identityFixture {
	t.Helper()
	ctx := t.Context()
	f := newRecoveryFixture(t)
	db := f.db
	policy := db.StoragePolicy.Create().SetName("local").SetType(string(types.PolicyTypeLocal)).
		SetDirNameRule("uploads").SetFileNameRule("{originname}").SetSettings(&types.PolicySetting{}).SaveX(ctx)
	db.Group.UpdateOne(f.user.Edges.Group).SetStoragePolicyID(policy.ID).SetMaxStorage(1000).ExecX(ctx)
	db.User.UpdateOne(f.user).SetStorage(26).SetSettings(&types.UserSetting{VersionRetention: true}).ExecX(ctx)
	f.storagePolicyClient = inventory.NewStoragePolicyClient(db, cache.NewMemoStore("", f.l))
	makeEntity := func(name string, size int64) *ent.Entity {
		return db.Entity.Create().SetType(int(types.EntityTypeVersion)).SetSource(name).SetSize(size).
			SetReferenceCount(1).SetStoragePolicyID(policy.ID).SetUserID(f.user.ID).SaveX(ctx)
	}
	old, current := makeEntity("previous", 6), makeEntity("current", 7)
	temp := f.create(ctx, f.root, "temporary", types.FileTypeFolder)
	doc := db.File.Create().SetName("draft.txt").SetOwner(f.user).SetParent(f.root).SetType(int(types.FileTypeFile)).
		SetSize(current.Size).SetStoragePolicyFiles(policy.ID).SetPrimaryEntity(current.ID).AddEntities(old, current).SaveX(ctx)
	src := db.File.Query().Where(file.ID(doc.ID)).WithMetadata().WithEntities().OnlyX(ctx)
	copied, _, err := f.fileClient.Copy(ctx, &inventory.CopyParameter{Files: []*ent.File{src}, DstMap: map[int][]*ent.File{f.root.ID: {temp}}})
	require.NoError(t, err)
	original := db.File.UpdateOne(doc).SetName("renamed.txt").SaveX(ctx)
	replacement := db.File.UpdateOne(copied[doc.ID][0]).SetParent(f.root).SaveX(ctx)
	require.NotEqual(t, original.ID, replacement.ID)
	require.Equal(t, current.ID, replacement.PrimaryEntity)
	require.Equal(t, 2, replacement.QueryEntities().CountX(ctx))
	return &identityFixture{recoveryFixture: f, original: original, replacement: replacement, old: old, current: current, uri: newMyUri().Join(doc.Name)}
}

func (f *identityFixture) bind(t *testing.T, p *fs.URI, id int) context.Context {
	t.Helper()
	ctx := context.WithValue(t.Context(), inventory.UserCtx{}, f.user)
	ctx, err := WithFileIDs(ctx, f.hasher, []*fs.URI{p}, []string{hashid.EncodeFileID(f.hasher, id)})
	require.NoError(t, err)
	return ctx
}

func (f *identityFixture) request(p *fs.URI, previous string) *fs.UploadRequest {
	version := types.EntityTypeVersion
	return &fs.UploadRequest{Props: &fs.UploadProps{Uri: p, Size: 9, EntityType: &version, PreviousVersion: previous,
		UploadSessionID: uuid.Must(uuid.NewV4()).String(), SavePath: "new", ExpireAt: time.Now().Add(time.Hour)}}
}

func TestIdentityContentAndVersionsRejectSharedEntitySubstitute(t *testing.T) {
	f := newIdentityFixture(t)
	ctx := f.bind(t, f.uri, f.original.ID)
	previous := hashid.EncodeEntityID(f.hasher, f.current.ID)
	for _, remove := range []bool{false, true} {
		_, err := f.VersionControl(ctx, f.uri, f.old.ID, remove)
		require.ErrorIs(t, err, fs.ErrFileChanged)
	}
	for _, version := range []string{"", previous} {
		_, err := f.PrepareUpload(ctx, f.request(f.uri, version))
		require.ErrorIs(t, err, fs.ErrFileChanged)
	}
	valid := f.bind(t, f.uri, f.replacement.ID)
	_, err := f.PrepareUpload(valid, f.request(f.uri, hashid.EncodeEntityID(f.hasher, f.old.ID)))
	require.ErrorIs(t, err, fs.ErrStaleVersion)
	require.Equal(t, serializer.CodeStaleVersion, serializer.Err(valid, err).Code)
	require.Equal(t, 2, f.db.Entity.Query().CountX(ctx))
	require.Equal(t, 2, f.db.Entity.GetX(ctx, f.old.ID).ReferenceCount)
	require.Zero(t, f.db.Metadata.Query().CountX(ctx))
	require.EqualValues(t, 26, f.db.User.GetX(ctx, f.user.ID).Storage)
	require.True(t, f.db.File.GetX(ctx, f.replacement.ID).UpdatedAt.Equal(f.replacement.UpdatedAt))

	_, err = f.VersionControl(valid, f.uri, f.old.ID, false)
	require.NoError(t, err)
	require.Equal(t, f.old.ID, f.db.File.GetX(ctx, f.replacement.ID).PrimaryEntity)
	_, err = f.VersionControl(valid, f.uri, f.current.ID, true)
	require.NoError(t, err)
	require.Equal(t, 1, f.replacement.QueryEntities().CountX(ctx))
	require.Equal(t, 2, f.original.QueryEntities().CountX(ctx))
	require.Equal(t, f.current.ID, f.db.File.GetX(ctx, f.original.ID).PrimaryEntity)
	require.EqualValues(t, 19, f.db.User.GetX(ctx, f.user.ID).Storage)
}

func TestIdentityMissingTargetNeverCreatesFile(t *testing.T) {
	f := newIdentityFixture(t)
	missing := newMyUri().Join("missing", "draft.txt")
	ctx := f.bind(t, missing, f.original.ID)
	before := f.db.File.Query().CountX(ctx)
	_, err := f.PrepareUpload(ctx, f.request(missing, ""))
	require.Equal(t, serializer.CodeConflict, serializer.Err(ctx, err).Code)
	_, err = f.VersionControl(ctx, missing, f.old.ID, true)
	require.Equal(t, serializer.CodeConflict, serializer.Err(ctx, err).Code)
	require.Equal(t, before, f.db.File.Query().CountX(ctx))
	require.EqualValues(t, 26, f.db.User.GetX(ctx, f.user.ID).Storage)
	require.Zero(t, f.db.Metadata.Query().CountX(ctx))
}

func TestIdentityMatchingUploadPreservesHistory(t *testing.T) {
	f := newIdentityFixture(t)
	ctx := f.bind(t, f.uri, f.replacement.ID)
	session, err := f.PrepareUpload(ctx, f.request(f.uri, hashid.EncodeEntityID(f.hasher, f.current.ID)))
	require.NoError(t, err)
	require.False(t, session.NewFileCreated)
	require.Equal(t, f.replacement.ID, session.FileID)
	updated, err := f.CompleteUpload(ctx, session)
	require.NoError(t, err)
	require.Equal(t, session.FileID, updated.ID())
	require.Equal(t, session.EntityID, f.db.File.GetX(ctx, f.replacement.ID).PrimaryEntity)
	require.Equal(t, 3, f.replacement.QueryEntities().CountX(ctx))
	require.Equal(t, 2, f.original.QueryEntities().CountX(ctx))
	require.EqualValues(t, 35, f.db.User.GetX(ctx, f.user.ID).Storage)
}
