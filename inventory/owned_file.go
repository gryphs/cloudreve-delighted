package inventory

import (
	"context"
	"slices"
	"strings"

	"github.com/cloudreve/Cloudreve/v4/ent"
	"github.com/cloudreve/Cloudreve/v4/ent/file"
	"github.com/cloudreve/Cloudreve/v4/ent/metadata"
	"github.com/cloudreve/Cloudreve/v4/ent/share"
	"github.com/cloudreve/Cloudreve/v4/inventory/types"
	"github.com/samber/lo"
)

const MetadataUploadSessionID = "sys:upload_session_id"

// OwnedFile is a current, non-symbolic item reachable from the account root.
// Path contains unescaped name components, excluding the root itself.
type OwnedFile struct {
	File *ent.File
	Path []string
}

// ResolveOwnedFiles resolves one page of IDs. A detached folder keeps its
// children on soft delete, so validating just the immediate parent is not
// sufficient. Fetch missing ancestors once per level, never once per item.
func ResolveOwnedFiles(ctx context.Context, db *ent.Client, uid int, ids []int, details bool) (map[int]OwnedFile, error) {
	result := make(map[int]OwnedFile, len(ids))
	if uid <= 0 || len(ids) == 0 {
		return result, nil
	}
	query := db.File.Query().Where(file.IDIn(ids...), file.OwnerID(uid), file.FileChildrenNotNil(),
		file.TypeIn(int(types.FileTypeFile), int(types.FileTypeFolder)), file.IsSymbolic(false),
		file.Not(file.HasMetadataWith(metadata.Name(MetadataUploadSessionID), metadata.DeletedAtIsNil())))
	if details {
		query.WithMetadata(func(q *ent.MetadataQuery) { q.Where(metadata.IsPublic(true)) }).
			WithShares(func(q *ent.ShareQuery) { q.Select(share.FieldID) })
	} else {
		query.Select(file.FieldID, file.FieldType, file.FieldName, file.FieldFileChildren, file.FieldOwnerID)
	}
	items, err := query.All(ctx)
	if err != nil {
		return nil, err
	}

	nodes, err := fileAncestry(ctx, db, items, false)
	if err != nil {
		return nil, err
	}
	for _, item := range items {
		if path, ok := pathToRoot(item, nodes); ok {
			result[item.ID] = OwnedFile{File: item, Path: path}
		}
	}
	return result, nil
}

// fileAncestry batches a level across all source owners in the page. ACLs
// are needed only on the direct parents of single-document shares.
func fileAncestry(ctx context.Context, db *ent.Client, items []*ent.File, withParentACL bool) (map[int]*ent.File, error) {
	owners := lo.Uniq(lo.Map(items, func(item *ent.File, _ int) int { return item.OwnerID }))
	var err error
	nodes := make(map[int]*ent.File, len(items))
	for level := items; len(level) > 0; {
		for _, node := range level {
			nodes[node.ID] = node
		}
		var missing []int
		for _, node := range level {
			id := node.FileChildren
			if _, seen := nodes[id]; id > 0 && !seen {
				nodes[id] = nil // a missing or foreign parent is never retried
				missing = append(missing, id)
			}
		}
		if len(missing) == 0 {
			break
		}
		fields := []string{file.FieldID, file.FieldType, file.FieldName, file.FieldFileChildren, file.FieldOwnerID}
		if withParentACL {
			fields = append(fields, file.FieldProps)
			withParentACL = false
		}
		level, err = db.File.Query().Where(file.IDIn(missing...), file.OwnerIDIn(owners...),
			file.Type(int(types.FileTypeFolder)), file.IsSymbolic(false)).
			Select(fields...).All(ctx)
		if err != nil {
			return nil, err
		}
	}

	return nodes, nil
}

func pathToRoot(item *ent.File, nodes map[int]*ent.File) ([]string, bool) {
	var path []string
	seen := make(map[int]bool)
	for node := item; node != nil && !seen[node.ID]; node = nodes[node.FileChildren] {
		seen[node.ID] = true
		if node.OwnerID != item.OwnerID || node != item && node.Type != int(types.FileTypeFolder) {
			break
		}
		if node.FileChildren == 0 {
			if node != item && node.Name == RootFolderName {
				slices.Reverse(path)
				return path, true
			}
			break
		}
		if node.Name == "" || node.Name == "." || node.Name == ".." || strings.Contains(node.Name, "/") {
			break
		}
		path = append(path, node.Name)
	}
	return nil, false
}
