package manager

import (
	"context"
	"strings"
	"testing"

	"github.com/cloudreve/Cloudreve/v4/ent"
	"github.com/cloudreve/Cloudreve/v4/inventory"
	"github.com/cloudreve/Cloudreve/v4/pkg/filemanager/fs"
	"github.com/cloudreve/Cloudreve/v4/pkg/filemanager/fs/dbfs"
	"github.com/cloudreve/Cloudreve/v4/pkg/setting"
	"github.com/stretchr/testify/require"
)

type searchManagerSettings struct {
	setting.Provider
	stream bool
	preset string
}

func (s searchManagerSettings) DBFS(context.Context) *setting.DBFS {
	return &setting.DBFS{UseSSEForSearch: s.stream}
}
func (s searchManagerSettings) SearchCategoryQuery(context.Context, setting.SearchCategory) string {
	return s.preset
}

// A flat listing completes in one call without invoking a stream callback.
type flatSearchFS struct {
	fs.FileSystem
	calls int
	files []fs.File
	path  string
}

func (f *flatSearchFS) List(_ context.Context, path *fs.URI, _ ...fs.Option) (fs.File, *fs.ListFileResult, error) {
	f.calls++
	f.path = path.String()
	return nil, &fs.ListFileResult{
		Files: f.files, Pagination: &inventory.PaginationResults{IsCursor: true, PageSize: 1, NextPageToken: "next"},
	}, nil
}

func TestListNegotiatesSearchStreamingAndKeepsCursor(t *testing.T) {
	doc := dbfs.OwnedFileSummary(&ent.User{ID: 1}, inventory.OwnedFile{File: &ent.File{ID: 1, Name: "budget.txt"}, Path: []string{"budget.txt"}})
	for _, test := range []struct {
		name                            string
		enabled, client, empty, wantSSE bool
	}{
		{"site disabled", false, true, false, false},
		{"JSON client", true, false, false, false},
		{"SSE page", true, true, false, true},
		{"SSE empty continuation", true, true, true, true},
	} {
		t.Run(test.name, func(t *testing.T) {
			storage := &flatSearchFS{}
			if !test.empty {
				storage.files = []fs.File{doc}
			}
			m := &manager{settings: searchManagerSettings{stream: test.enabled, preset: "type=file&name=*.txt"}, fs: storage}
			path, err := fs.NewUriFromString("cloudreve://my?category=document&name=budget")
			require.NoError(t, err)
			args := &ListArgs{PageSize: 1}
			called := 0
			if test.client {
				args.StreamResponseCallback = func(_ fs.File, rows []fs.File) {
					called++
					require.Equal(t, storage.files, rows)
				}
			}
			_, result, err := m.List(t.Context(), path, args)
			require.NoError(t, err)
			require.Equal(t, path.String(), storage.path)
			require.Equal(t, "next", result.Pagination.NextPageToken)
			if test.wantSSE {
				require.Equal(t, 1, called)
				require.Empty(t, result.Files)
			} else {
				require.Zero(t, called)
				require.Equal(t, storage.files, result.Files)
			}
		})
	}
}

func TestListRejectsInvalidSearchBeforeFilesystemAccess(t *testing.T) {
	storage := &flatSearchFS{}
	m := &manager{settings: searchManagerSettings{stream: true, preset: "category=image"}, fs: storage}
	path, err := fs.NewUriFromString("cloudreve://my")
	require.NoError(t, err)
	args := &ListArgs{StreamResponseCallback: func(fs.File, []fs.File) { t.Fatal("unexpected event") }}
	for _, raw := range []string{"category=document&name=budget", "category=unknown", "name=%ZZ", "updated_lte=bad"} {
		_, _, err = m.List(t.Context(), path.SetQuery(raw), args)
		require.Error(t, err)
	}
	args.PageToken = strings.Repeat("x", 8193)
	_, _, err = m.List(t.Context(), path.SetQuery("name=test"), args)
	require.Error(t, err)
	require.Zero(t, storage.calls)
}
