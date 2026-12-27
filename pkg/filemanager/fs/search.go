package fs

import (
	"context"
	"net/url"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/cloudreve/Cloudreve/v4/inventory"
	"github.com/cloudreve/Cloudreve/v4/inventory/types"
	"github.com/cloudreve/Cloudreve/v4/pkg/setting"
)

// SearchParameters reads an unresolved URI for callers inspecting the path.
// Listing files must use ResolveSearch, which also validates category presets.
func (u *URI) SearchParameters() *inventory.SearchFileParameters {
	params, _ := parseSearchQuery(u.U.RawQuery, false)
	return params
}

// ResolveSearch keeps the user's conditions and the administrator's preset
// separate. For example, OR'ed extensions never become alternate keywords.
func (u *URI) ResolveSearch(ctx context.Context, settings setting.Provider) (*inventory.SearchFileParameters, error) {
	params, err := parseSearchQuery(u.U.RawQuery, false)
	if err != nil || params == nil || params.Category == "" {
		return params, err
	}
	category := SearchCategoryFromString(params.Category)
	if settings == nil || category == setting.CategoryUnknown {
		return nil, inventory.ErrInvalidSearch
	}
	preset, err := parseSearchQuery(settings.SearchCategoryQuery(ctx, category), true)
	if err != nil || preset == nil {
		return nil, inventory.ErrInvalidSearch
	}
	params.Preset = preset
	return params, nil
}

func parseSearchQuery(raw string, preset bool) (*inventory.SearchFileParameters, error) {
	if len(raw) > 64<<10 {
		return nil, inventory.ErrTooManyArguments
	}
	q, err := url.ParseQuery(raw)
	if err != nil {
		return nil, inventory.ErrInvalidSearch
	}
	res := &inventory.SearchFileParameters{}
	filtered := false
	for key, values := range q {
		if !utf8.ValidString(key) || strings.ContainsRune(key, 0) || len(values) == 0 {
			return nil, inventory.ErrInvalidSearch
		}
		for _, value := range values {
			if !utf8.ValidString(value) || strings.ContainsRune(value, 0) {
				return nil, inventory.ErrInvalidSearch
			}
		}
		value := values[0]
		switch key {
		case QuerySearchName:
			if len(values) > inventory.MaxSearchNames {
				return nil, inventory.ErrTooManyArguments
			}
			for _, name := range values {
				if name == "" || name == `""` || (preset && strings.TrimSpace(name) == "") {
					return nil, inventory.ErrInvalidSearch
				}
				if len(name) > 1024 || strings.Count(name, inventory.SearchWildcard) > 16 {
					return nil, inventory.ErrTooManyArguments
				}
			}
			res.Name = values
			filtered = true
		case QuerySearchNameOpOr, QuerySearchUseOr:
			res.NameOperatorOr = true
		case QuerySearchCaseFolding:
			res.CaseFolding = true
		case QuerySearchTypeCategory:
			if preset || len(values) != 1 || value == "" {
				return nil, inventory.ErrInvalidSearch
			}
			res.Category = value
			filtered = true
		case QuerySearchType:
			kind := types.FileTypeFromString(value)
			if len(values) != 1 || kind != types.FileTypeFile && kind != types.FileTypeFolder {
				return nil, inventory.ErrInvalidSearch
			}
			res.Type = &kind
			filtered = true
		case QuerySearchSizeGte, QuerySearchSizeLte:
			size, err := strconv.ParseInt(value, 10, 64)
			if err != nil || len(values) != 1 || size < 0 {
				return nil, inventory.ErrInvalidSearch
			}
			if key == QuerySearchSizeGte {
				res.SizeGte = size
			} else {
				res.SizeLte = size
			}
			// Old URIs use zero as an unbounded side. It cannot be the
			// only condition in a preset or the entire folder would match.
			filtered = filtered || !preset || size > 0
		case QuerySearchCreatedGte, QuerySearchCreatedLte, QuerySearchUpdatedGte, QuerySearchUpdatedLte:
			seconds, err := strconv.ParseInt(value, 10, 64)
			if err != nil || len(values) != 1 || seconds < -62135596800 || seconds >= 253402300799 {
				return nil, inventory.ErrInvalidSearch
			}
			stamp := time.Unix(seconds, 0)
			switch key {
			case QuerySearchCreatedGte:
				res.CreatedAtGte = &stamp
			case QuerySearchCreatedLte:
				res.CreatedAtLte = &stamp
			case QuerySearchUpdatedGte:
				res.UpdatedAtGte = &stamp
			case QuerySearchUpdatedLte:
				res.UpdatedAtLte = &stamp
			}
			filtered = true
		default:
			exact := strings.HasPrefix(key, QuerySearchMetadataExact)
			attr := strings.TrimPrefix(key, QuerySearchMetadataPrefix)
			if exact {
				attr = strings.TrimPrefix(key, QuerySearchMetadataExact)
			} else if key == attr {
				if preset {
					return nil, inventory.ErrInvalidSearch
				}
				continue // preserve unrelated, non-search URI options
			}
			if attr == "" || len(values) != 1 || utf8.RuneCountInString(attr) > 255 {
				return nil, inventory.ErrInvalidSearch
			}
			if len(res.Metadata) >= inventory.MaxSearchMetadata || len(value) > 16<<10 {
				return nil, inventory.ErrTooManyArguments
			}
			res.Metadata = append(res.Metadata, inventory.MetadataFilter{Key: attr, Value: value, Exact: exact})
			filtered = true
		}
	}
	if !filtered {
		return nil, nil
	}
	return res, nil
}
