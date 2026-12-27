package inventory

import (
	"errors"
	"strings"
	"time"

	"entgo.io/ent/dialect"
	"entgo.io/ent/dialect/sql"
	"github.com/cloudreve/Cloudreve/v4/ent"
	"github.com/cloudreve/Cloudreve/v4/ent/file"
	"github.com/cloudreve/Cloudreve/v4/ent/metadata"
	"github.com/cloudreve/Cloudreve/v4/ent/predicate"
)

// Bound the expression tree independently of each database's bind limit.
// Each category and the request have their own allowance.
const (
	MaxSearchNames    = 256
	MaxSearchMetadata = 64
)

var (
	ErrInvalidSearch = errors.New("invalid search parameters")
	likeLiterals     = strings.NewReplacer("!", "!!", "%", "!%", "_", "!_")
	globLiterals     = strings.NewReplacer("[", "[[]", "]", "[]]", "?", "[?]", "*", "[*]")
)

// SearchNameParts separates literal spans at '*' wildcards. Bare keywords
// and quoted phrases match substrings. An explicit leading or trailing '*'
// anchors the other end, as in the built-in "*.txt" category filters.
// The trash navigator uses the same rules against decoded original names.
func SearchNameParts(name string) []string {
	if len(name) >= 2 && name[0] == '"' && name[len(name)-1] == '"' {
		return []string{"", name[1 : len(name)-1], ""}
	}
	if !strings.HasPrefix(name, SearchWildcard) && !strings.HasSuffix(name, SearchWildcard) {
		name = SearchWildcard + name + SearchWildcard
	}
	return strings.Split(name, SearchWildcard)
}

// Bind the whole pattern, escaping only literal spans. GLOB supplies a
// case-sensitive match on SQLite without changing connection-wide settings.
func searchText(s *sql.Selector, field string, parts []string, fold bool) {
	column := s.C(field)
	wildcard, escape := "%", likeLiterals
	glob := !fold && s.Dialect() == dialect.SQLite
	if glob {
		wildcard, escape = "*", globLiterals
	}
	for i := range parts {
		parts[i] = escape.Replace(parts[i])
	}
	pattern := strings.Join(parts, wildcard)
	s.Where(sql.P(func(b *sql.Builder) {
		switch {
		case glob:
			b.Ident(column).WriteString(" GLOB ").Arg(pattern)
		case fold:
			b.WriteString("LOWER(").Ident(column).WriteString(") LIKE LOWER(").Arg(pattern).WriteString(") ESCAPE '!'")
		case s.Dialect() == dialect.MySQL:
			b.WriteString("BINARY ").Ident(column).WriteString(" LIKE ").Arg(pattern).WriteString(" ESCAPE '!'")
		default:
			b.Ident(column).WriteString(" LIKE ").Arg(pattern).WriteString(" ESCAPE '!'")
		}
	}))
}

func (f *fileClient) searchQuery(q *ent.FileQuery, args *SearchFileParameters, _ []*ent.File, ownerID int) *ent.FileQuery {
	q.Where(file.OwnerID(ownerID))
	for _, group := range []*SearchFileParameters{args, args.Preset} {
		if group == nil {
			continue
		}
		if len(group.Name) > 0 {
			names := make([]predicate.File, 0, len(group.Name))
			for _, name := range group.Name {
				names = append(names, func(s *sql.Selector) {
					searchText(s, file.FieldName, SearchNameParts(name), group.CaseFolding)
				})
			}
			if group.NameOperatorOr {
				q.Where(file.Or(names...))
			} else {
				q.Where(file.And(names...))
			}
		}
		if group.Type != nil {
			q.Where(file.TypeEQ(int(*group.Type)))
		}
		for _, item := range group.Metadata {
			filters := []predicate.Metadata{metadata.IsPublic(true), metadata.DeletedAtIsNil(), metadata.NameEQ(item.Key)}
			if item.Exact {
				filters = append(filters, metadata.ValueEQ(item.Value))
			} else if item.Value != "" {
				filters = append(filters, func(s *sql.Selector) {
					searchText(s, metadata.FieldValue, []string{"", item.Value, ""}, true)
				})
			}
			q.Where(file.HasMetadataWith(filters...))
		}
		if group.SizeGte > 0 {
			q.Where(file.SizeGTE(group.SizeGte))
		}
		if group.SizeLte > 0 {
			q.Where(file.SizeLTE(group.SizeLte))
		}
		// URI bounds have second precision. An exclusive next-second
		// boundary also works on databases that round fractional seconds.
		if group.CreatedAtLte != nil {
			q.Where(file.CreatedAtLT(group.CreatedAtLte.Truncate(time.Second).Add(time.Second)))
		}
		if group.CreatedAtGte != nil {
			q.Where(file.CreatedAtGTE(*group.CreatedAtGte))
		}
		if group.UpdatedAtLte != nil {
			q.Where(file.UpdatedAtLT(group.UpdatedAtLte.Truncate(time.Second).Add(time.Second)))
		}
		if group.UpdatedAtGte != nil {
			q.Where(file.UpdatedAtGTE(*group.UpdatedAtGte))
		}
	}
	return q
}
