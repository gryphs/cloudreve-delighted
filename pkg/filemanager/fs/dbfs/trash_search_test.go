package dbfs

import (
	"fmt"
	"net/url"
	"path/filepath"
	"testing"
	"time"

	"github.com/cloudreve/Cloudreve/v4/ent"
	"github.com/cloudreve/Cloudreve/v4/ent/file"
	_ "github.com/cloudreve/Cloudreve/v4/ent/runtime"
	"github.com/cloudreve/Cloudreve/v4/inventory"
	"github.com/cloudreve/Cloudreve/v4/inventory/types"
	"github.com/cloudreve/Cloudreve/v4/pkg/boolset"
	"github.com/cloudreve/Cloudreve/v4/pkg/conf"
	"github.com/cloudreve/Cloudreve/v4/pkg/filemanager/fs"
	"github.com/cloudreve/Cloudreve/v4/pkg/hashid"
	"github.com/cloudreve/Cloudreve/v4/pkg/setting"
	"github.com/stretchr/testify/require"
)

func newNavigatorSearchDatabase(t *testing.T) (*ent.Client, inventory.FileClient, *ent.User, *ent.User, hashid.Encoder) {
	t.Helper()
	ctx := t.Context()
	db, err := ent.Open("sqlite3", filepath.Join(t.TempDir(), "search.db")+"?_fk=1")
	require.NoError(t, err)
	t.Cleanup(func() { require.NoError(t, db.Close()) })
	require.NoError(t, db.Schema.Create(ctx))
	h, err := hashid.New("search-navigator")
	require.NoError(t, err)
	permissions := &boolset.BooleanSet{}
	boolset.Set(types.GroupPermissionShareDownload, true, permissions)
	group := db.Group.Create().SetName("team").SetPermissions(permissions).SetSettings(&types.GroupSetting{}).SaveX(ctx)
	member := func(email string) *ent.User {
		u := db.User.Create().SetNick("User").SetEmail(email).SetGroupID(group.ID).SetSettings(&types.UserSetting{}).SaveX(ctx)
		u.Edges.Group = group
		return u
	}
	return db, inventory.NewFileClient(db, conf.SQLiteDB, h), member("owner@example.org"), member("reader@example.org"), h
}

func TestTrashSearchByOriginalNameAndCategory(t *testing.T) {
	ctx := t.Context()
	db, client, owner, other, h := newNavigatorSearchDatabase(t)
	trash := NewTrashNavigator(owner, client, nil, &setting.DBFS{}, h)
	base, err := fs.NewUriFromString("cloudreve://my")
	require.NoError(t, err)
	at := time.Date(2026, 12, 1, 0, 0, 0, 0, time.UTC)
	store := func(uid int, unique, name string, size int64, public bool) *ent.Metadata {
		doc := db.File.Create().SetName(unique).SetOwnerID(uid).SetCreatedAt(at).SetUpdatedAt(at.Add(500 * time.Millisecond)).
			SetSize(size).SetType(int(types.FileTypeFile)).SaveX(ctx)
		return db.Metadata.Create().SetFile(doc).SetName(MetadataRestoreUri).SetValue(base.Join("预算 100%_Q1", name).String()).
			SetIsPublic(public).SaveX(ctx)
	}
	names := []string{"预算 100%_Q1.txt", "预算 100%_Q1.PDF", "预算 100%_Q1.png", "other.txt", "预算 100X_Q1.txt"}
	for i, name := range names {
		store(owner.ID, fmt.Sprintf("uuid-%d", i), name, int64(i), true)
	}
	store(other.ID, "uuid-other", names[0], 0, true)
	store(owner.ID, "uuid-private", names[0], 0, false)
	stale := store(owner.ID, "uuid-stale", names[0], 0, true)
	db.Metadata.UpdateOne(stale).SetDeletedAt(time.Now()).SaveX(ctx)
	kind := types.FileTypeFile
	preset := &inventory.SearchFileParameters{Type: &kind, Name: []string{"*.txt", "*.pdf"}, NameOperatorOr: true, CaseFolding: true}
	query := func(search *inventory.SearchFileParameters) []string {
		t.Helper()
		var result []string
		cursor := ""
		for page := 0; ; page++ {
			require.Less(t, page, 10)
			res, err := trash.Children(ctx, nil, &ListArgs{
				Search: search, Page: &inventory.PaginationArgs{PageSize: 1, PageToken: cursor, OrderBy: file.FieldCreatedAt, Order: inventory.OrderDirectionDesc},
			})
			require.NoError(t, err)
			require.True(t, res.Pagination.IsCursor)
			require.LessOrEqual(t, len(res.Files), 1)
			for _, row := range res.Files {
				require.Equal(t, owner.ID, row.OwnerID())
				require.Contains(t, row.Uri(false).String(), "cloudreve://trash/uuid-")
				result = append(result, row.DisplayName())
			}
			cursor = res.Pagination.NextPageToken
			if cursor == "" {
				return result
			}
		}
	}

	search := &inventory.SearchFileParameters{Category: "document", Preset: preset, Name: []string{"预算", "100%_"}, UpdatedAtLte: &at}
	require.Equal(t, []string{names[1], names[0]}, query(search))
	require.Len(t, search.Name, 2)
	require.Len(t, search.Preset.Name, 2)
	require.Equal(t, []string{names[1], names[0]}, query(&inventory.SearchFileParameters{Preset: preset, Name: []string{"*%_q1*"}, CaseFolding: true}))
	require.Equal(t, []string{names[1]}, query(&inventory.SearchFileParameters{Preset: preset, Name: []string{"100%_"}, SizeGte: 1}))
	require.Equal(t, []string{names[2], names[1], names[0]}, query(&inventory.SearchFileParameters{Metadata: []inventory.MetadataFilter{
		{Key: MetadataRestoreUri, Value: url.PathEscape("预算 100%_Q1")},
	}}))
	require.Empty(t, query(&inventory.SearchFileParameters{Name: []string{"uuid-"}}))
	require.Empty(t, query(&inventory.SearchFileParameters{Name: []string{"预算", "other"}}))
}

func TestTrashSearchAdvancesPastBoundedEmptyPage(t *testing.T) {
	ctx := t.Context()
	db, client, owner, _, h := newNavigatorSearchDatabase(t)
	trash := NewTrashNavigator(owner, client, nil, &setting.DBFS{}, h)
	for i := 0; i < 513; {
		count := min(100, 513-i)
		create := make([]*ent.FileCreate, count)
		for j := range create {
			create[j] = db.File.Create().SetName(fmt.Sprintf("uuid-%d", i+j)).SetOwnerID(owner.ID).SetType(int(types.FileTypeFile))
		}
		files := db.File.CreateBulk(create...).SaveX(ctx)
		meta := make([]*ent.MetadataCreate, count)
		for j, row := range files {
			meta[j] = db.Metadata.Create().SetFile(row).SetName(MetadataRestoreUri).SetIsPublic(true).SetValue(fmt.Sprintf("cloudreve://my/file-%d", i+j))
		}
		db.Metadata.CreateBulk(meta...).ExecX(ctx)
		i += count
	}
	args := &ListArgs{Page: &inventory.PaginationArgs{PageSize: 1}, Search: &inventory.SearchFileParameters{Name: []string{"file-512"}}}
	first, err := trash.Children(ctx, nil, args)
	require.NoError(t, err)
	require.Empty(t, first.Files)
	require.NotEmpty(t, first.Pagination.NextPageToken)
	args.Page.PageToken = first.Pagination.NextPageToken
	last, err := trash.Children(ctx, nil, args)
	require.NoError(t, err)
	require.Len(t, last.Files, 1)
	require.Equal(t, "file-512", last.Files[0].DisplayName())
	require.Empty(t, last.Pagination.NextPageToken)
}
