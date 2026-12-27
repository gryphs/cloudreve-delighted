package fs

import (
	"context"
	"fmt"
	"strings"
	"testing"

	"github.com/cloudreve/Cloudreve/v4/inventory"
	"github.com/cloudreve/Cloudreve/v4/inventory/types"
	"github.com/cloudreve/Cloudreve/v4/pkg/setting"
	"github.com/stretchr/testify/require"
)

type searchSettings struct {
	setting.Provider
	queries map[setting.SearchCategory]string
}

func (s searchSettings) SearchCategoryQuery(_ context.Context, category setting.SearchCategory) string {
	return s.queries[category]
}

func TestResolveSearchPreservesCategoryAndUserGroups(t *testing.T) {
	settings := searchSettings{queries: map[setting.SearchCategory]string{
		setting.CategoryDocument: "type=file&use_or&name=*.txt&name=*.doc&size_gte=4&meta_source=team",
		setting.CategoryImage:    "type=file&case_folding&name_op_or&name=*.jpg&name=*.png",
	}}
	path, err := NewUriFromString("cloudreve://id:password@share/Team?category=document&name=budget&name=2026&case_folding&size_lte=32&exact_meta_tag=FY&updated_lte=42")
	require.NoError(t, err)
	raw := path.String()
	for range 2 {
		res, err := path.ResolveSearch(t.Context(), settings)
		require.NoError(t, err)
		require.Equal(t, "document", res.Category)
		require.Equal(t, []string{"budget", "2026"}, res.Name)
		require.True(t, res.CaseFolding)
		require.False(t, res.NameOperatorOr)
		require.EqualValues(t, 32, res.SizeLte)
		require.Zero(t, res.SizeGte)
		require.EqualValues(t, 42, res.UpdatedAtLte.Unix())
		require.Nil(t, res.Type)
		require.Equal(t, []inventory.MetadataFilter{{Key: "tag", Value: "FY", Exact: true}}, res.Metadata)
		preset := res.Preset
		require.True(t, preset.NameOperatorOr)
		require.False(t, preset.CaseFolding)
		require.Equal(t, types.FileTypeFile, *preset.Type)
		require.Equal(t, []string{"*.txt", "*.doc"}, preset.Name)
		require.EqualValues(t, 4, preset.SizeGte)
		require.Zero(t, preset.SizeLte)
		require.Equal(t, []inventory.MetadataFilter{{Key: "source", Value: "team"}}, preset.Metadata)
		require.Equal(t, raw, path.String())
	}
	res, err := path.SetQuery("category=image&name_op_or&name=P&name=Q&size_gte=0").ResolveSearch(t.Context(), settings)
	require.NoError(t, err)
	require.True(t, res.NameOperatorOr && !res.CaseFolding && res.Preset.NameOperatorOr && res.Preset.CaseFolding)
	require.Zero(t, res.SizeGte)
	res, err = path.SetQuery("category=image").ResolveSearch(t.Context(), settings)
	require.NoError(t, err)
	require.Len(t, res.Preset.Name, 2)
	require.Nil(t, res.Name)
	require.Nil(t, path.SetQuery("").SearchParameters())
	res, err = path.SetQuery("other=ok&use_or&case_folding").ResolveSearch(t.Context(), settings)
	require.NoError(t, err)
	require.Nil(t, res)
}

func TestResolveSearchRejectsInvalidOrNestedPresets(t *testing.T) {
	path, err := NewUriFromString("cloudreve://my?category=video&name=budget")
	require.NoError(t, err)
	for _, raw := range []string{"", " ", "name=", "use_or", "case_folding", "size_gte=0&size_lte=0",
		"category=document", "type=file&category=image", "name=*.mkv&category=", "type=invalid", "type=file&unknown=ignored",
		"size_gte=abc", "updated_lte=1.5", "name=ok&meta_bad=%ZZ", "type=file&name="} {
		_, err := path.ResolveSearch(t.Context(), searchSettings{queries: map[setting.SearchCategory]string{setting.CategoryVideo: raw}})
		require.ErrorIs(t, err, inventory.ErrInvalidSearch, raw)
	}
	for _, raw := range []string{"category=unknown", "category=", "category=image&category=video", "type=broken",
		"size_lte=-1", "created_gte=bad", "updated_lte=9223372036854775807", "name=%ZZ", "name=%00", "meta_=x",
		"exact_meta_=x", "name=%ff", "type=file&size_gte=1&size_gte=5"} {
		_, err := path.SetQuery(raw).ResolveSearch(t.Context(), nil)
		require.ErrorIs(t, err, inventory.ErrInvalidSearch, raw)
	}
	var metadata strings.Builder
	for i := 0; i <= inventory.MaxSearchMetadata; i++ {
		fmt.Fprintf(&metadata, "meta_%d=x&", i)
	}
	for _, raw := range []string{strings.Repeat("name=a&", inventory.MaxSearchNames+1), "name=" + strings.Repeat("a", 1025),
		"name=" + strings.Repeat("*a", 17), "name=" + strings.Repeat("x", 64<<10), metadata.String()} {
		_, err := path.SetQuery(raw).ResolveSearch(t.Context(), nil)
		require.ErrorIs(t, err, inventory.ErrTooManyArguments)
	}
}
