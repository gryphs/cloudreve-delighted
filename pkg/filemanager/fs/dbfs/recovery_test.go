package dbfs

import (
	"context"
	"fmt"
	"testing"
	"time"

	"github.com/cloudreve/Cloudreve/v4/ent"
	"github.com/cloudreve/Cloudreve/v4/ent/metadata"
	"github.com/cloudreve/Cloudreve/v4/inventory"
	"github.com/cloudreve/Cloudreve/v4/inventory/types"
	"github.com/cloudreve/Cloudreve/v4/pkg/conf"
	"github.com/cloudreve/Cloudreve/v4/pkg/filemanager/eventhub"
	"github.com/cloudreve/Cloudreve/v4/pkg/filemanager/fs"
	"github.com/cloudreve/Cloudreve/v4/pkg/filemanager/lock"
	"github.com/cloudreve/Cloudreve/v4/pkg/hashid"
	"github.com/cloudreve/Cloudreve/v4/pkg/logging"
	"github.com/cloudreve/Cloudreve/v4/pkg/serializer"
	"github.com/cloudreve/Cloudreve/v4/pkg/setting"
	"github.com/stretchr/testify/require"
)

type recoverySettings struct{ fileEventTestSettings }

func (recoverySettings) DBFS(context.Context) *setting.DBFS {
	return &setting.DBFS{MaxPageSize: 100}
}

type recoveryFixture struct {
	*DBFS
	db    *ent.Client
	root  *ent.File
	other *ent.User
}

func newRecoveryFixture(t *testing.T) *recoveryFixture {
	t.Helper()
	ctx := t.Context()
	db, files, owner, other, h := newNavigatorSearchDatabase(t)
	group := db.Group.UpdateOne(owner.Edges.Group).SetSettings(&types.GroupSetting{TrashRetention: 3600}).SaveX(ctx)
	owner.Edges.Group = group
	l := logging.NewConsoleLogger(logging.LevelError)
	users := inventory.NewUserClient(db)
	hub := eventhub.NewEventHub(users, inventory.NewFsEventClient(db, conf.SQLiteDB), recoverySettings{})
	t.Cleanup(hub.Close)
	root := db.File.Create().SetOwner(owner).SetName("").SetType(int(types.FileTypeFolder)).SaveX(ctx)
	f := &DBFS{user: owner, navigators: map[string]Navigator{}, fileClient: files, userClient: users,
		shareClient: inventory.NewShareClient(db, conf.SQLiteDB, h), hasher: h, l: l,
		ls: lock.NewMemLS(h, l), eventHub: hub, settingClient: recoverySettings{}}
	t.Cleanup(f.Recycle)
	return &recoveryFixture{DBFS: f, db: db, root: root, other: other}
}

func (f *recoveryFixture) session(t *testing.T, u *ent.User) *DBFS {
	t.Helper()
	other := &DBFS{user: u, navigators: map[string]Navigator{}, fileClient: f.fileClient, userClient: f.userClient,
		shareClient: f.shareClient, hasher: f.hasher, l: f.l, ls: f.ls, eventHub: f.eventHub, settingClient: f.settingClient}
	t.Cleanup(other.Recycle)
	return other
}

func (f *recoveryFixture) create(ctx context.Context, parent *ent.File, name string, kind types.FileType) *ent.File {
	return f.db.File.Create().SetParent(parent).SetOwner(f.user).SetName(name).SetType(int(kind)).SaveX(ctx)
}

func TestRecoveryExactReceiptsAndPartialSuccess(t *testing.T) {
	f := newRecoveryFixture(t)
	db := f.db
	var ids []int
	var receipts []*fs.URI
	ctx := WithTrashReceipt(t.Context(), func(id int, uri string) {
		p, err := fs.NewUriFromString(uri)
		require.NoError(t, err)
		ids = append(ids, id)
		receipts = append(receipts, p)
	})
	parent := f.create(ctx, f.root, "Draft %#+", types.FileTypeFolder)
	dst := f.create(ctx, f.root, "Other", types.FileTypeFolder)
	doc := f.create(ctx, parent, "Plan 100%?.txt", types.FileTypeFile)
	db.File.UpdateOne(doc).SetSize(100).SetPrimaryEntity(7).ExecX(ctx)
	db.WorkspaceEntry.Create().SetUser(f.user).SetFile(doc).SetStarredAt(123).SaveX(ctx)
	db.Metadata.Create().SetFile(doc).SetName("tag").SetValue("retain").SaveX(ctx)
	src := newMyUri().Join(parent.Name, doc.Name)
	missing := newMyUri().Join("missing")
	err := f.SoftDelete(ctx, src, src, missing)
	require.Error(t, err)
	res := serializer.Err(ctx, err)
	require.Equal(t, serializer.CodeBatchOperationNotFullyCompleted, res.Code)
	require.Contains(t, res.AggregatedError, missing.String())
	require.Equal(t, []int{doc.ID}, ids)
	first := receipts[0]
	require.Equal(t, newTrashUri(db.File.GetX(ctx, doc.ID).Name).String(), first.String())
	exp := db.Metadata.Query().Where(metadata.FileID(doc.ID), metadata.Name(MetadataExpectedCollectTime)).OnlyX(ctx)
	require.WithinDuration(t, time.Now().Add(time.Hour), time.Unix(parseExpiry(t, exp.Value), 0), 5*time.Second)

	second := f.create(ctx, parent, doc.Name, types.FileTypeFile)
	require.NoError(t, f.SoftDelete(ctx, src))
	require.Equal(t, []int{doc.ID, second.ID}, ids)
	require.NotEqual(t, first.String(), receipts[1].String())
	blocker := f.create(ctx, parent, doc.Name, types.FileTypeFile)
	require.Error(t, f.Restore(ctx, first))
	require.Len(t, receipts, 2)
	require.Equal(t, blocker.Name, db.File.GetX(ctx, blocker.ID).Name)
	err = f.RestoreTo(ctx, newMyUri().Join(dst.Name), first, first, newTrashUri("missing"))
	require.Error(t, err)
	require.Equal(t, serializer.CodeBatchOperationNotFullyCompleted, serializer.Err(ctx, err).Code)
	require.Len(t, receipts, 3)
	require.Equal(t, first.String(), receipts[2].String())
	require.Equal(t, doc.ID, ids[2])
	got := db.File.GetX(ctx, doc.ID)
	require.Equal(t, doc.Name, got.Name)
	require.Equal(t, dst.ID, got.FileChildren)
	require.Equal(t, 7, got.PrimaryEntity)
	require.EqualValues(t, 100, got.Size)
	require.Equal(t, "tag", got.QueryMetadata().OnlyX(ctx).Name)
	require.Equal(t, doc.ID, db.WorkspaceEntry.Query().OnlyX(ctx).FileID)
	require.Error(t, f.Restore(ctx, first))
	require.Len(t, receipts, 3)

	db.File.UpdateOne(parent).ClearParent().SetName("detached").ExecX(ctx)
	require.Error(t, f.Restore(ctx, receipts[1]))
	require.Len(t, receipts, 3)
	require.NoError(t, f.RestoreTo(ctx, newMyUri(), receipts[1]))
	require.Equal(t, f.root.ID, db.File.GetX(ctx, second.ID).FileChildren)
	require.Equal(t, receipts[1].String(), receipts[3].String())
}

func parseExpiry(t *testing.T, raw string) int64 {
	t.Helper()
	var value int64
	_, err := fmt.Sscan(raw, &value)
	require.NoError(t, err)
	return value
}

func TestRecoveryRejectsForeignAndInvalidLocations(t *testing.T) {
	f := newRecoveryFixture(t)
	other := f.session(t, f.other)
	var receipts []string
	ctx := WithTrashReceipt(t.Context(), func(_ int, uri string) { receipts = append(receipts, uri) })
	dir := f.create(ctx, f.root, "folder", types.FileTypeFolder)
	f.create(ctx, dir, "nested", types.FileTypeFolder)
	f.create(ctx, f.root, "file", types.FileTypeFile)
	link := f.create(ctx, f.root, "link", types.FileTypeFolder)
	f.db.File.UpdateOne(link).SetIsSymbolic(true).ExecX(ctx)
	require.NoError(t, f.SoftDelete(ctx, newMyUri().Join(dir.Name)))
	trashed := newTrashUri(f.db.File.GetX(ctx, dir.ID).Name)
	require.Error(t, other.Restore(ctx, trashed))
	foreign := newMyIDUri(hashid.EncodeUserID(f.hasher, f.other.ID))
	for _, dst := range []*fs.URI{foreign, newTrashUri("dst"), newMyUri().Join("file"), newMyUri().Join("link"),
		newMyUri().Join("folder", "nested"), newMyUri().SetQuery("name=test")} {
		require.Error(t, f.RestoreTo(ctx, dst, trashed), dst.String())
	}
	require.Error(t, f.Restore(ctx, trashed.Root(), newMyUri()))
	require.Len(t, receipts, 1)
	require.NoError(t, f.Restore(ctx, trashed))
	require.Equal(t, []string{trashed.String(), trashed.String()}, receipts)
}
