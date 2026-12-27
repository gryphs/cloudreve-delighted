package dbfs

import (
	"context"
	"net/url"
	"regexp"
	"strings"

	"github.com/cloudreve/Cloudreve/v4/ent"
	"github.com/cloudreve/Cloudreve/v4/inventory"
	"github.com/cloudreve/Cloudreve/v4/pkg/filemanager/fs"
)

type trashNameGroup struct {
	any      bool
	patterns []*regexp.Regexp
}

// In the trash, files are stored under random identifiers. Apply name
// conditions only to the decoded basename, never to the enclosing path or
// identifier. Keep every other filter, including exact metadata, in SQL.
func trashSearchFilters(search *inventory.SearchFileParameters) (*inventory.SearchFileParameters, []trashNameGroup, error) {
	query := *search
	if query.Preset != nil {
		preset := *query.Preset
		query.Preset = &preset
	}
	var groups []trashNameGroup
	for _, group := range []*inventory.SearchFileParameters{&query, query.Preset} {
		if group == nil {
			continue
		}
		if len(group.Name) == 0 {
			// Old clients sent encodeURI(keyword) as a fuzzy metadata query.
			for i, m := range group.Metadata {
				if m.Key != MetadataRestoreUri || m.Exact || m.Value == "" {
					continue
				}
				name, err := url.PathUnescape(m.Value)
				if err != nil {
					name = m.Value
				}
				group.Name = []string{name}
				group.CaseFolding = true
				group.Metadata = append(group.Metadata[:i:i], group.Metadata[i+1:]...)
				break
			}
		}
		if len(group.Name) == 0 {
			continue
		}
		matcher := trashNameGroup{any: group.NameOperatorOr}
		prefix := "(?s)^"
		if group.CaseFolding {
			prefix = "(?is)^"
		}
		for _, name := range group.Name {
			parts := inventory.SearchNameParts(name)
			for i := range parts {
				parts[i] = regexp.QuoteMeta(parts[i])
			}
			pattern, err := regexp.Compile(prefix + strings.Join(parts, ".*") + "$")
			if err != nil {
				return nil, nil, inventory.ErrInvalidSearch
			}
			matcher.patterns = append(matcher.patterns, pattern)
		}
		groups = append(groups, matcher)
		group.Name = nil
	}
	return &query, groups, nil
}

func (group trashNameGroup) matches(name string) bool {
	for _, p := range group.patterns {
		if p.MatchString(name) == group.any {
			return group.any
		}
	}
	return !group.any
}

func matchesTrashName(model *ent.File, groups []trashNameGroup) bool {
	for _, m := range model.Edges.Metadata {
		if !m.IsPublic || m.DeletedAt != nil || m.Name != MetadataRestoreUri {
			continue
		}
		uri, err := fs.NewUriFromString(m.Value)
		if err != nil {
			return false
		}
		name := uri.Name()
		for _, group := range groups {
			if !group.matches(name) {
				return false
			}
		}
		return true
	}
	return false
}

func (t *trashNavigator) searchTrash(ctx context.Context, args *ListArgs) (*ListResult, error) {
	search, groups, err := trashSearchFilters(args.Search)
	if err != nil {
		return nil, err
	}
	if len(groups) == 0 {
		return t.baseNavigator.children(ctx, nil, args)
	}

	ctx = context.WithValue(ctx, inventory.LoadFilePublicMetadata{}, true)
	page := *args.Page
	page.UseCursorPagination = true
	params := &inventory.ListFileParameters{PaginationArgs: &page, Search: search, MixedType: true}
	size := page.PageSize
	if size <= 0 {
		size = defaultPageSize
	}
	result := &ListResult{MixedType: true, Pagination: &inventory.PaginationResults{IsCursor: true, PageSize: size}}
	// Scan bounded batches even for rare matches. If all scanned rows are
	// filtered out, the cursor must still advance to the next batch.
	budget := max(512, size)
	var previous *ent.File
	for budget > 0 {
		page.PageSize = min(128, budget)
		batch, err := t.fileClient.GetChildFiles(ctx, params, t.user.ID, nil)
		if err != nil {
			return nil, err
		}
		for _, model := range batch.Files {
			if matchesTrashName(model, groups) {
				if len(result.Files) == size {
					result.Pagination.NextPageToken, err = inventory.GetFileNextPageToken(t.hasher, previous, params, false)
					return result, err
				}
				result.Files = append(result.Files, newFile(nil, model))
			}
			previous = model
		}
		budget -= len(batch.Files)
		result.Pagination.NextPageToken = batch.NextPageToken
		if batch.NextPageToken == "" || len(batch.Files) == 0 {
			break
		}
		page.PageToken = batch.NextPageToken
	}
	return result, nil
}
