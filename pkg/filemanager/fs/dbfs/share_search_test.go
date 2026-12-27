package dbfs

import (
	"context"
	"encoding/base64"
	"fmt"
	"strings"
	"testing"

	"github.com/cloudreve/Cloudreve/v4/ent"
	"github.com/cloudreve/Cloudreve/v4/ent/file"
	"github.com/cloudreve/Cloudreve/v4/inventory"
	"github.com/cloudreve/Cloudreve/v4/inventory/types"
	"github.com/cloudreve/Cloudreve/v4/pkg/conf"
	"github.com/cloudreve/Cloudreve/v4/pkg/filemanager/fs"
	"github.com/cloudreve/Cloudreve/v4/pkg/hashid"
	"github.com/cloudreve/Cloudreve/v4/pkg/setting"
	"github.com/stretchr/testify/require"
)

type observedSearchClient struct {
	inventory.FileClient
	parents []int
	lookups int
}

func (c *observedSearchClient) GetChildFiles(ctx context.Context, args *inventory.ListFileParameters, uid int, roots ...*ent.File) (*inventory.ListFileResult, error) {
	c.lookups++
	for _, parent := range roots {
		c.parents = append(c.parents, parent.ID)
	}
	return c.FileClient.GetChildFiles(ctx, args, uid, roots...)
}

func TestShareSearchChecksVisibilityBeforeStreamingAndPaging(t *testing.T) {
	ctx := t.Context()
	db, files, owner, reader, h := newNavigatorSearchDatabase(t)
	client := &observedSearchClient{FileClient: files}
	shares := inventory.NewShareClient(db, conf.SQLiteDB, h)
	root := db.File.Create().SetName("").SetOwner(owner).SetType(int(types.FileTypeFolder)).SaveX(ctx)
	dir := db.File.Create().SetName("shared").SetParent(root).SetOwner(owner).SetType(int(types.FileTypeFolder)).SaveX(ctx)
	policy := func(mask int) *types.FileProps {
		return &types.FileProps{Access: types.AccessRules{hashid.EncodeUserID(h, reader.ID): mask}}
	}
	add := func(parent *ent.File, name string) *ent.File {
		return db.File.Create().SetName(name).SetParent(parent).SetOwner(owner).SetType(int(types.FileTypeFile)).SaveX(ctx)
	}
	denied := db.File.Create().SetName("hidden").SetParent(dir).SetOwner(owner).SetType(int(types.FileTypeFolder)).SetProps(policy(0)).SaveX(ctx)
	symbolic := db.File.Create().SetName("shortcut").SetParent(dir).SetOwner(owner).SetType(int(types.FileTypeFolder)).SetIsSymbolic(true).SaveX(ctx)
	visible := db.File.Create().SetName("allowed").SetParent(dir).SetOwner(owner).SetType(int(types.FileTypeFolder)).SetProps(policy(inventory.View)).SaveX(ctx)
	hidden := add(dir, "budget-private.txt")
	db.File.UpdateOne(hidden).SetProps(policy(0)).SaveX(ctx)
	add(denied, "budget-denied.txt")
	add(symbolic, "budget-link.txt")
	add(dir, "unrelated.txt")
	add(visible, "report.png")
	add(root, "budget-above.txt")
	first, second, child := add(dir, "budget-A.TXT"), add(dir, "budget-B.pdf"), add(visible, "report-1.txt")

	link := func(source *ent.File) (*shareNavigator, *File) {
		t.Helper()
		s, err := shares.Upsert(ctx, &inventory.CreateShareParams{FileID: source.ID, OwnerID: owner.ID, Password: "password",
			Props: &types.ShareProps{Access: types.AccessRules{"everyone": inventory.View | inventory.Comment}}})
		require.NoError(t, err)
		path, err := fs.NewUriFromString(fs.NewShareUri(hashid.EncodeShareID(h, s.ID), "password"))
		require.NoError(t, err)
		nav := NewShareNavigator(reader, client, shares, nil, &setting.DBFS{MaxRecursiveSearchedFolder: 32}, h).(*shareNavigator)
		t.Cleanup(nav.Recycle)
		parent, err := nav.To(ctx, path)
		require.NoError(t, err)
		return nav, parent
	}

	kind := types.FileTypeFile
	preset := &inventory.SearchFileParameters{Type: &kind, NameOperatorOr: true, CaseFolding: true, Name: []string{"*.txt", "*.pdf"}}
	search := &inventory.SearchFileParameters{Category: "document", Preset: preset, Name: []string{"budget", "report"}, NameOperatorOr: true}
	nav, parent := link(dir)
	for _, stream := range []bool{false, true} {
		cursor := ""
		var got []int
		collect := func(items []*File) {
			for _, row := range items {
				require.Equal(t, "password", row.Uri(false).Password())
				require.Equal(t, row.ID() != child.ID, row.Capabilities().Enabled(int(NavigatorCapabilityComment)))
				got = append(got, row.ID())
			}
		}
		for page := 0; ; page++ {
			require.Less(t, page, 6)
			args := &ListArgs{Page: &inventory.PaginationArgs{PageSize: 1, PageToken: cursor, OrderBy: file.FieldName}, Search: search}
			if stream {
				args.StreamCallback = collect
			}
			result, err := nav.Children(ctx, parent, args)
			require.NoError(t, err)
			if stream {
				require.Empty(t, result.Files)
			} else {
				collect(result.Files)
			}
			cursor = result.Pagination.NextPageToken
			if cursor == "" {
				break
			}
			if _, inner, ok := strings.Cut(cursor, "|"); ok && inner != "" {
				raw, err := base64.StdEncoding.DecodeString(inner)
				require.NoError(t, err)
				require.NotContains(t, string(raw), "private")
				require.NotContains(t, string(raw), "string")
			}
		}
		require.Equal(t, []int{first.ID, second.ID, child.ID}, got)
	}
	require.NotContains(t, client.parents, denied.ID)
	require.NotContains(t, client.parents, symbolic.ID)
	require.Contains(t, client.parents, visible.ID)

	one, virtual := link(first)
	for _, term := range []string{"budget-A", "budget-B", "report"} {
		result, err := one.Children(ctx, virtual, &ListArgs{Page: &inventory.PaginationArgs{PageSize: 3},
			Search: &inventory.SearchFileParameters{Preset: preset, Name: []string{term}}})
		require.NoError(t, err)
		require.True(t, result.SingleFileView)
		require.Empty(t, result.Pagination.NextPageToken)
		if term == "budget-A" {
			require.Len(t, result.Files, 1)
			require.Equal(t, first.ID, result.Files[0].ID())
		} else {
			require.Empty(t, result.Files)
		}
	}
}

func TestShareSearchBoundsHiddenSiblings(t *testing.T) {
	ctx := t.Context()
	db, files, owner, reader, h := newNavigatorSearchDatabase(t)
	client := &observedSearchClient{FileClient: files}
	shares := inventory.NewShareClient(db, conf.SQLiteDB, h)
	root := db.File.Create().SetName("").SetOwner(owner).SetType(int(types.FileTypeFolder)).SaveX(ctx)
	dir := db.File.Create().SetName("shared").SetParent(root).SetOwner(owner).SetType(int(types.FileTypeFolder)).SaveX(ctx)
	for i := 0; i < 512; {
		add := make([]*ent.FileCreate, min(64, 512-i))
		for j := range add {
			add[j] = db.File.Create().SetName(fmt.Sprintf("hidden-%d.txt", i+j)).SetOwner(owner).SetParent(dir).
				SetType(int(types.FileTypeFile)).SetProps(&types.FileProps{Access: types.AccessRules{"everyone": 0}})
		}
		db.File.CreateBulk(add...).ExecX(ctx)
		i += len(add)
	}
	visible := db.File.Create().SetName("visible.txt").SetParent(dir).SetOwner(owner).SetType(int(types.FileTypeFile)).SaveX(ctx)
	share, err := shares.Upsert(ctx, &inventory.CreateShareParams{FileID: dir.ID, OwnerID: owner.ID, Props: &types.ShareProps{}})
	require.NoError(t, err)
	path, err := fs.NewUriFromString(fs.NewShareUri(hashid.EncodeShareID(h, share.ID), ""))
	require.NoError(t, err)
	nav := NewShareNavigator(reader, client, shares, nil, &setting.DBFS{MaxRecursiveSearchedFolder: 8}, h)
	t.Cleanup(nav.Recycle)
	parent, err := nav.To(ctx, path)
	require.NoError(t, err)
	query := func(cursor string) *ListResult {
		t.Helper()
		result, err := nav.Children(ctx, parent, &ListArgs{Page: &inventory.PaginationArgs{PageSize: 1, OrderBy: file.FieldName, PageToken: cursor},
			Search: &inventory.SearchFileParameters{Name: []string{"*.txt"}}})
		require.NoError(t, err)
		return result
	}
	first := query("")
	require.Empty(t, first.Files)
	require.NotEmpty(t, first.Pagination.NextPageToken)
	require.LessOrEqual(t, client.lookups, 8)
	_, inner, ok := strings.Cut(first.Pagination.NextPageToken, "|")
	require.True(t, ok)
	raw, err := base64.StdEncoding.DecodeString(inner)
	require.NoError(t, err)
	require.NotContains(t, string(raw), "hidden")
	last := query(first.Pagination.NextPageToken)
	require.Len(t, last.Files, 1)
	require.Equal(t, visible.ID, last.Files[0].ID())
}
