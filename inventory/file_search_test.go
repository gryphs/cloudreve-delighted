package inventory

import (
	"context"
	stdsql "database/sql"
	"errors"
	"fmt"
	"path/filepath"
	"sync"
	"testing"
	"time"

	"entgo.io/ent/dialect"
	entsql "entgo.io/ent/dialect/sql"
	"github.com/cloudreve/Cloudreve/v4/ent"
	"github.com/cloudreve/Cloudreve/v4/ent/file"
	_ "github.com/cloudreve/Cloudreve/v4/ent/runtime"
	"github.com/cloudreve/Cloudreve/v4/inventory/types"
	"github.com/cloudreve/Cloudreve/v4/pkg/boolset"
	"github.com/cloudreve/Cloudreve/v4/pkg/conf"
	"github.com/cloudreve/Cloudreve/v4/pkg/hashid"
	"github.com/stretchr/testify/require"
)

type fileSearchDriver struct {
	dialect.Driver
	kind    string
	mu      sync.Mutex
	limit   int
	args    [][]any
	failAt  int
	failErr error
}

func (d *fileSearchDriver) Dialect() string { return d.kind }
func (d *fileSearchDriver) Query(ctx context.Context, query string, args, rows any) error {
	parameters := args.([]any)
	d.mu.Lock()
	d.args = append(d.args, append([]any(nil), parameters...))
	tooMany := d.limit > 0 && len(parameters) > d.limit
	fail := d.failAt > 0 && len(d.args) == d.failAt
	d.mu.Unlock()
	if fail {
		return d.failErr
	}
	if tooMany {
		return fmt.Errorf("query exceeds the test bind limit: %d", len(parameters))
	}
	if d.Driver == nil {
		*rows.(*entsql.Rows) = entsql.Rows{ColumnScanner: emptyFileSearchRows{}}
		return nil
	}
	return d.Driver.Query(ctx, query, args, rows)
}

type emptyFileSearchRows struct{}

func (emptyFileSearchRows) Close() error                               { return nil }
func (emptyFileSearchRows) ColumnTypes() ([]*stdsql.ColumnType, error) { return nil, nil }
func (emptyFileSearchRows) Columns() ([]string, error)                 { return file.Columns, nil }
func (emptyFileSearchRows) Err() error                                 { return nil }
func (emptyFileSearchRows) Next() bool                                 { return false }
func (emptyFileSearchRows) NextResultSet() bool                        { return false }
func (emptyFileSearchRows) Scan(...any) error                          { return nil }

func TestGetChildFilesBoundsParentParameters(t *testing.T) {
	for _, db := range []struct {
		kind string
		conf conf.DBType
	}{
		{dialect.Postgres, conf.PostgresDB},
		{dialect.SQLite, conf.SQLiteDB},
		{dialect.MySQL, conf.MySqlDB},
	} {
		for _, count := range []int{2, 32767, 65534} {
			t.Run(fmt.Sprintf("%s/%d", db.kind, count), func(t *testing.T) {
				driver := &fileSearchDriver{kind: db.kind, limit: sqlParamLimit(db.conf)}
				client := NewFileClient(ent.NewClient(ent.Driver(driver)), db.conf, nil)
				roots := make([]*ent.File, count)
				for i := range roots {
					roots[i] = &ent.File{ID: 100000 + i}
				}
				result, err := client.GetChildFiles(context.Background(), &ListFileParameters{
					PaginationArgs: &PaginationArgs{PageSize: 2},
					Search:         &SearchFileParameters{Name: []string{"needle"}},
					MixedType:      true,
				}, 1, roots...)
				require.NoError(t, err)
				require.Empty(t, result.Files)
				require.Len(t, driver.args, (count+29999)/30000)
				seen := make(map[int]int, count)
				for _, args := range driver.args {
					require.LessOrEqual(t, len(args), driver.limit)
					for _, arg := range args {
						if id, ok := arg.(int); ok && id >= 100000 {
							seen[id]++
						}
					}
				}
				require.Len(t, seen, count)
				for _, occurrences := range seen {
					require.Equal(t, 1, occurrences, "each parent should be bound once")
				}
			})
		}
	}
}

func TestGetChildFilesReservesSearchAndCursorParameters(t *testing.T) {
	driver := &fileSearchDriver{kind: dialect.Postgres, limit: 32}
	encoder, err := hashid.New("file-search-test")
	require.NoError(t, err)
	client := NewFileClient(ent.NewClient(ent.Driver(driver)), conf.PostgresDB, encoder).(*fileClient)
	client.maxSQlParam = driver.limit
	date := time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC)
	kind := types.FileTypeFile
	search := &SearchFileParameters{
		Name: []string{"needle"}, Type: &kind, Metadata: []MetadataFilter{{Key: "tag", Value: "yes"}},
		SizeGte: 1, SizeLte: 10, CreatedAtGte: &date, CreatedAtLte: &date, UpdatedAtGte: &date, UpdatedAtLte: &date,
	}
	token, err := (&PageToken{ID: 1, Time: &date}).Encode(encoder, hashid.EncodeFileID)
	require.NoError(t, err)
	roots := make([]*ent.File, 24)
	for i := range roots {
		roots[i] = &ent.File{ID: i + 1}
	}
	_, err = client.GetChildFiles(context.Background(), &ListFileParameters{
		PaginationArgs: &PaginationArgs{PageSize: 2, OrderBy: file.FieldUpdatedAt, PageToken: token},
		MixedType:      true, Search: search,
	}, 1, roots...)
	require.NoError(t, err)
	require.Greater(t, len(driver.args), 1)
	for _, args := range driver.args {
		require.LessOrEqual(t, len(args), driver.limit)
	}
	search.Name = make([]string, driver.limit)
	result, err := client.GetChildFiles(context.Background(), &ListFileParameters{
		PaginationArgs: &PaginationArgs{PageSize: 2}, Search: search,
	}, 1, roots...)
	require.ErrorIs(t, err, ErrTooManyArguments)
	require.Nil(t, result)
}

type fileSearchFixture struct {
	client *ent.Client
	files  *fileClient
	driver *fileSearchDriver
	owner  int
	roots  []*ent.File
}

func newFileSearchFixture(t *testing.T) *fileSearchFixture {
	t.Helper()
	db, err := stdsql.Open("sqlite3", filepath.Join(t.TempDir(), "search.db"))
	require.NoError(t, err)
	driver := &fileSearchDriver{Driver: entsql.OpenDB(dialect.SQLite, db), kind: dialect.SQLite}
	client := ent.NewClient(ent.Driver(driver))
	t.Cleanup(func() { require.NoError(t, client.Close()) })
	ctx := context.Background()
	require.NoError(t, client.Schema.Create(ctx))
	group, err := client.Group.Create().SetName("test").SetPermissions(&boolset.BooleanSet{}).Save(ctx)
	require.NoError(t, err)
	owner, err := client.User.Create().SetEmail("owner@example.com").SetNick("owner").SetGroupID(group.ID).Save(ctx)
	require.NoError(t, err)
	other, err := client.User.Create().SetEmail("other@example.com").SetNick("other").SetGroupID(group.ID).Save(ctx)
	require.NoError(t, err)
	for _, user := range []*ent.User{owner, other} {
		_, err := client.File.Create().SetName("needle-orphan").SetOwnerID(user.ID).SetType(int(types.FileTypeFile)).Save(ctx)
		require.NoError(t, err)
	}
	root, err := client.File.Create().SetName(RootFolderName).SetOwnerID(owner.ID).SetType(int(types.FileTypeFolder)).Save(ctx)
	require.NoError(t, err)
	roots := make([]*ent.File, 48)
	for i := range roots {
		roots[i], err = client.File.Create().SetName(fmt.Sprintf("parent-%02d", i)).
			SetOwnerID(owner.ID).SetParent(root).SetType(int(types.FileTypeFolder)).Save(ctx)
		require.NoError(t, err)
	}
	base := time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC)
	for i := len(roots) - 1; i >= 0; i-- {
		for j := 0; j < 2; j++ {
			item, err := client.File.Create().
				SetName(fmt.Sprintf("needle-%s-%02d-%d", []string{"z", "A", "\u00e9"}[i%3], i, j)).
				SetOwnerID(owner.ID).SetParent(roots[i]).SetType(int(types.FileTypeFile)).
				SetSize(int64((i + j) % 5)).SetCreatedAt(base.Add(time.Duration((i+j)%4) * time.Second)).
				SetUpdatedAt(base.Add(time.Duration((i+j)%3) * time.Second)).Save(ctx)
			require.NoError(t, err)
			if j == 0 {
				_, err = client.Metadata.Create().SetFile(item).SetName("tag").SetValue("yes").SetIsPublic(true).Save(ctx)
				require.NoError(t, err)
			}
		}
		if i%3 == 0 {
			_, err := client.File.Create().SetName(fmt.Sprintf("needle-folder-%02d", i)).
				SetOwnerID(owner.ID).SetParent(roots[i]).SetType(int(types.FileTypeFolder)).Save(ctx)
			require.NoError(t, err)
		}
	}
	_, err = client.File.Create().SetName("needle-outside").SetOwnerID(owner.ID).SetParent(root).
		SetType(int(types.FileTypeFile)).Save(ctx)
	require.NoError(t, err)
	encoder, err := hashid.New("file-search-test")
	require.NoError(t, err)
	return &fileSearchFixture{client: client, files: NewFileClient(client, conf.SQLiteDB, encoder).(*fileClient),
		driver: driver, owner: owner.ID, roots: roots}
}

func TestGetChildFilesBatchedCursorOrdering(t *testing.T) {
	f := newFileSearchFixture(t)
	ctx := context.WithValue(context.Background(), LoadFilePublicMetadata{}, true)
	ids := make([]int, len(f.roots))
	for i, root := range f.roots {
		ids[i] = root.ID
	}
	for _, orderBy := range []string{file.FieldID, file.FieldName, file.FieldSize, file.FieldCreatedAt, file.FieldUpdatedAt} {
		for _, direction := range []OrderDirection{OrderDirectionAsc, OrderDirectionDesc} {
			t.Run(orderBy+"/"+string(direction), func(t *testing.T) {
				f.driver.limit = 0
				search := &SearchFileParameters{Name: []string{"needle"},
					Metadata: []MetadataFilter{{Key: "tag", Value: "yes", Exact: true}}}
				args := &ListFileParameters{PaginationArgs: &PaginationArgs{PageSize: 2, OrderBy: orderBy, Order: direction},
					MixedType: true, Search: search}
				query := f.client.File.Query().Where(file.FileChildrenIn(ids...))
				expected, err := f.files.searchQuery(query, search, f.roots, f.owner).
					Order(getFileOrderOption(args)...).Unique(false).IDs(ctx)
				require.NoError(t, err)
				f.driver.limit, f.files.maxSQlParam = 32, 32
				var got []int
				tokens := map[string]bool{}
				for {
					result, err := f.files.GetChildFiles(ctx, args, f.owner, append(f.roots, f.roots[0])...)
					require.NoError(t, err)
					require.LessOrEqual(t, len(result.Files), 2)
					for _, item := range result.Files {
						got = append(got, item.ID)
						require.Len(t, item.Edges.Metadata, 1)
					}
					if result.NextPageToken == "" {
						break
					}
					require.False(t, tokens[result.NextPageToken], "cursor must advance")
					tokens[result.NextPageToken] = true
					args.PageToken = result.NextPageToken
				}
				require.Equal(t, expected, got)
			})
		}
	}
}

func TestGetChildFilesBatchedFoldersAndSpecialRoots(t *testing.T) {
	f := newFileSearchFixture(t)
	ctx := context.Background()
	ids := make([]int, len(f.roots))
	for i, root := range f.roots {
		ids[i] = root.ID
	}
	for _, test := range []struct {
		name       string
		folderOnly bool
		mixed      bool
		pageSize   int
	}{
		{name: "folders first", pageSize: 8},
		{name: "folders only", folderOnly: true, pageSize: 8},
		{name: "bounded large page", mixed: true, pageSize: 1000},
	} {
		t.Run(test.name, func(t *testing.T) {
			f.driver.limit = 0
			query := f.client.File.Query().Where(file.FileChildrenIn(ids...))
			if test.folderOnly {
				query.Where(file.TypeEQ(int(types.FileTypeFolder)))
			}
			if !test.mixed {
				query.Order(file.ByType(entsql.OrderDesc()))
			}
			expected, err := query.Order(file.ByID()).Unique(false).IDs(ctx)
			require.NoError(t, err)
			f.driver.limit, f.files.maxSQlParam = 32, 32
			args := &ListFileParameters{
				PaginationArgs: &PaginationArgs{UseCursorPagination: true, PageSize: test.pageSize},
				FolderOnly:     test.folderOnly, MixedType: test.mixed,
			}
			var got []int
			for page := 0; ; page++ {
				require.Less(t, page, 20)
				result, err := f.files.GetChildFiles(ctx, args, f.owner, f.roots...)
				require.NoError(t, err)
				for _, item := range result.Files {
					got = append(got, item.ID)
				}
				if result.NextPageToken == "" {
					break
				}
				args.PageToken = result.NextPageToken
			}
			require.Equal(t, expected, got)
		})
	}
	args := &ListFileParameters{PaginationArgs: &PaginationArgs{PageSize: 10},
		MixedType: true, Search: &SearchFileParameters{Name: []string{"orphan"}}}
	result, err := f.files.GetChildFiles(ctx, args, f.owner, nil)
	require.NoError(t, err)
	require.Len(t, result.Files, 1)
	require.Equal(t, f.owner, result.Files[0].OwnerID)
	result, err = f.files.GetChildFiles(ctx, args, 0, nil)
	require.NoError(t, err)
	require.Empty(t, result.Files)
}

func TestGetChildFilesDoesNotHideBatchErrors(t *testing.T) {
	f := newFileSearchFixture(t)
	f.driver.limit, f.files.maxSQlParam = 32, 32
	f.driver.args = nil
	f.driver.failAt = 3 // The first two groups succeed, then their merge fails.
	f.driver.failErr = errors.New("database unavailable")
	result, err := f.files.GetChildFiles(context.Background(), &ListFileParameters{
		PaginationArgs: &PaginationArgs{UseCursorPagination: true, PageSize: 2}, MixedType: true,
	}, f.owner, f.roots...)
	require.ErrorIs(t, err, f.driver.failErr)
	require.Nil(t, result)
}

func TestSearchCombinesIndependentNameGroupsAndBounds(t *testing.T) {
	ctx := t.Context()
	f := newFileSearchFixture(t)
	root := f.roots[0]
	folder := f.client.File.Create().SetName("Search cases").SetParent(root).SetOwnerID(f.owner).SetType(int(types.FileTypeFolder)).SaveX(ctx)
	sec := time.Date(2026, 8, 24, 16, 0, 0, 0, time.UTC)
	docs := []string{"budget.txt", "statement.txt", "budget.png", "BUDGET2.TXT", "budget.txt.bak", "empty.txt"}
	for i, size := range []int64{13, 6, 4, 1, 0, 0} {
		stamp := sec.Add(time.Duration(i) * time.Second)
		if i == 0 {
			stamp = sec.Add(999999 * time.Microsecond)
		}
		f.client.File.Create().SetName(docs[i]).SetOwnerID(f.owner).SetParent(folder).SetType(int(types.FileTypeFile)).
			SetSize(size).SetUpdatedAt(stamp).SetCreatedAt(stamp).SaveX(ctx)
	}
	f.client.File.Create().SetName("budget-folder.txt").SetParent(folder).SetOwnerID(f.owner).SetType(int(types.FileTypeFolder)).SaveX(ctx)
	kind, directory := types.FileTypeFile, types.FileTypeFolder
	preset := &SearchFileParameters{Name: []string{"*.txt", "*.csv"}, NameOperatorOr: true, CaseFolding: true, Type: &kind}
	check := func(search SearchFileParameters, names ...string) {
		t.Helper()
		res, err := f.files.GetChildFiles(ctx, &ListFileParameters{MixedType: true,
			PaginationArgs: &PaginationArgs{PageSize: 10}, Search: &search}, f.owner, folder)
		require.NoError(t, err)
		var got []string
		for _, file := range res.Files {
			got = append(got, file.Name)
		}
		require.ElementsMatch(t, names, got)
	}
	check(SearchFileParameters{Preset: preset}, docs[0], docs[1], docs[3], docs[5])
	check(SearchFileParameters{Preset: preset, Name: []string{"budget"}, CaseFolding: true}, docs[0], docs[3])
	check(SearchFileParameters{Preset: preset, Name: []string{"budget"}}, docs[0])
	check(SearchFileParameters{Preset: preset, Name: []string{"budget", "2"}, CaseFolding: true}, docs[3])
	check(SearchFileParameters{Preset: preset, Name: []string{"budget", "state"}, NameOperatorOr: true}, docs[0], docs[1])
	check(SearchFileParameters{Preset: preset, Type: &directory})
	check(SearchFileParameters{SizeGte: 7}, docs[0])
	check(SearchFileParameters{SizeLte: 1, Type: &kind}, docs[3], docs[4], docs[5])
	check(SearchFileParameters{SizeGte: 1, SizeLte: 4, Type: &kind}, docs[2], docs[3])
	check(SearchFileParameters{SizeGte: 2, SizeLte: 1})
	check(SearchFileParameters{SizeGte: 0, SizeLte: 0, Type: &kind}, docs...)
	check(SearchFileParameters{Preset: preset, CreatedAtGte: &sec, CreatedAtLte: &sec}, docs[0])
	check(SearchFileParameters{Preset: preset, UpdatedAtGte: &sec, UpdatedAtLte: &sec}, docs[0])
	past := time.Unix(1, 0)
	check(SearchFileParameters{Preset: preset, UpdatedAtLte: &past})
}

func TestSearchEscapesLiteralTextAndRejectsHiddenMetadata(t *testing.T) {
	ctx := context.WithValue(t.Context(), LoadFilePublicMetadata{}, true)
	f := newFileSearchFixture(t)
	dir := f.client.File.Create().SetName("Special").SetParent(f.roots[0]).SetOwnerID(f.owner).SetType(int(types.FileTypeFolder)).SaveX(ctx)
	add := func(name string) *ent.File {
		return f.client.File.Create().SetOwnerID(f.owner).SetParent(dir).SetName(name).SetType(int(types.FileTypeFile)).SaveX(ctx)
	}
	literal := add("a100%_B![?]*.PDF")
	add("a100XYB![?]X.PDF")
	add("xa100%_B![?]X.PDF.tmp")
	add("other.pdf")
	check := func(search SearchFileParameters, names ...string) {
		t.Helper()
		res, err := f.files.GetChildFiles(ctx, &ListFileParameters{MixedType: true,
			PaginationArgs: &PaginationArgs{PageSize: 10}, Search: &search}, f.owner, dir)
		require.NoError(t, err)
		var got []string
		for _, item := range res.Files {
			got = append(got, item.Name)
			for _, m := range item.Edges.Metadata {
				require.True(t, m.IsPublic)
				require.Nil(t, m.DeletedAt)
			}
		}
		require.ElementsMatch(t, names, got)
	}
	check(SearchFileParameters{Name: []string{"a100%_B!*"}}, literal.Name)
	check(SearchFileParameters{Name: []string{"a100%_b!*"}, CaseFolding: true}, literal.Name)
	check(SearchFileParameters{Name: []string{"*%_B![?]*.PDF"}, CaseFolding: false}, literal.Name)
	check(SearchFileParameters{Name: []string{"\"[?]*\""}}, literal.Name)
	check(SearchFileParameters{Name: []string{"*.pdf"}}, "other.pdf")
	check(SearchFileParameters{Name: []string{"*.pdf"}, CaseFolding: true}, "other.pdf", literal.Name, "a100XYB![?]X.PDF")
	check(SearchFileParameters{Name: []string{"%_", ".PDF"}}, literal.Name, "xa100%_B![?]X.PDF.tmp")
	check(SearchFileParameters{Name: []string{"*%_B!*.pdf"}, CaseFolding: true}, literal.Name)
	addMeta := func(key string, public bool) *ent.Metadata {
		return f.client.Metadata.Create().SetFile(literal).SetName(key).SetValue("Tax%_!").SetIsPublic(public).SaveX(ctx)
	}
	addMeta("visible", true)
	addMeta("private", false)
	stale := addMeta("deleted", true)
	f.client.Metadata.UpdateOne(stale).SetDeletedAt(time.Now()).SaveX(ctx)
	for _, key := range []string{"private", "deleted"} {
		for _, exact := range []bool{false, true} {
			check(SearchFileParameters{Metadata: []MetadataFilter{{Key: key, Exact: exact, Value: "Tax%_!"}}})
			check(SearchFileParameters{Preset: &SearchFileParameters{Metadata: []MetadataFilter{{Key: key, Exact: exact, Value: "Tax%_!"}}}})
		}
		check(SearchFileParameters{Metadata: []MetadataFilter{{Key: key}}})
	}
	check(SearchFileParameters{Metadata: []MetadataFilter{{Key: "visible", Value: "tax%_"}}}, literal.Name)
	check(SearchFileParameters{Metadata: []MetadataFilter{{Key: "visible", Exact: true, Value: "Tax%_!"}}}, literal.Name)
	check(SearchFileParameters{Metadata: []MetadataFilter{{Key: "visible", Exact: true, Value: "Tax"}}})
	check(SearchFileParameters{Metadata: []MetadataFilter{{Key: "visible", Value: "Tax_"}}})
}

func TestSearchReservesBothPresetAndRequestParameters(t *testing.T) {
	for _, d := range []string{dialect.SQLite, dialect.Postgres, dialect.MySQL} {
		t.Run(d, func(t *testing.T) {
			driver := &fileSearchDriver{kind: d, limit: 32}
			encoder, err := hashid.New("combined-search")
			require.NoError(t, err)
			client := NewFileClient(ent.NewClient(ent.Driver(driver)), conf.SQLiteDB, encoder).(*fileClient)
			client.maxSQlParam = driver.limit
			search := &SearchFileParameters{
				Name: []string{"*.txt", "foo_%*"}, Metadata: []MetadataFilter{{Key: "color", Value: "red_%!"}}, SizeLte: 100,
				Preset: &SearchFileParameters{Name: []string{"*.txt", "*.docx", "*.md"}, NameOperatorOr: true, CaseFolding: true,
					Metadata: []MetadataFilter{{Key: "tag", Exact: true, Value: "yes"}}, SizeGte: 3},
			}
			roots := make([]*ent.File, 24)
			for i := range roots {
				roots[i] = &ent.File{ID: i + 1}
			}
			token, err := (&PageToken{ID: 1, String: "page"}).Encode(encoder, hashid.EncodeFileID)
			require.NoError(t, err)
			args := &ListFileParameters{PaginationArgs: &PaginationArgs{PageSize: 2, PageToken: token, OrderBy: file.FieldName},
				MixedType: true, Search: search}
			_, err = client.GetChildFiles(t.Context(), args, 1, roots...)
			require.NoError(t, err)
			require.Greater(t, len(driver.args), 1)
			driver.args = nil
			search.Preset.Name = make([]string, 17)
			_, err = client.GetChildFiles(t.Context(), args, 1, roots...)
			require.ErrorIs(t, err, ErrTooManyArguments)
			require.Empty(t, driver.args)
			search.Preset.Preset = &SearchFileParameters{}
			_, err = client.GetChildFiles(t.Context(), args, 1, roots...)
			require.ErrorIs(t, err, ErrInvalidSearch)
		})
	}
}
