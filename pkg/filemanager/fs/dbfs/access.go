package dbfs

import (
	"context"
	"math"

	"github.com/cloudreve/Cloudreve/v4/inventory"
	"github.com/cloudreve/Cloudreve/v4/inventory/types"
	"github.com/cloudreve/Cloudreve/v4/pkg/boolset"
	"github.com/cloudreve/Cloudreve/v4/pkg/filemanager/fs"
)

func (n *shareNavigator) rights(file *File) int {
	mask := inventory.View
	if n.share != nil && n.share.Props != nil {
		mask = inventory.Rights(n.share.Props.Access, n.user, n.hasher)
	}
	if inventory.IsAnonymousUser(n.user) && n.owner != nil && n.owner.Edges.Group != nil && n.owner.Edges.Group.Settings != nil && n.owner.Edges.Group.Settings.RestrictGuests {
		mask &= inventory.View
	}
	if n.singleFileShare {
		mask &= inventory.View | inventory.Modify | inventory.Comment
	}
	if n.owner != nil && n.owner.ID == n.user.ID {
		return mask | inventory.View | inventory.Comment
	}
	for p := file; p != nil; p = p.Parent {
		if p.Model != nil && p.Model.Props != nil && len(p.Model.Props.Access) > 0 {
			mask &= inventory.Rights(p.Model.Props.Access, n.user, n.hasher)
		}
		if p == n.shareRoot {
			break
		}
	}
	return mask
}

func (n *shareNavigator) permissions(file *File) *boolset.BooleanSet {
	mask := n.rights(file)
	// Uploading to a folder can create a file or update a child. On a
	// specific document the editor can only replace an existing version.
	create := mask&inventory.Create != 0 && file != nil && file.Model != nil && file.Type() == types.FileTypeFolder
	// The parent of a single-file link is a virtual navigation root, not
	// a file to which the share grants access.
	comment := !inventory.IsAnonymousUser(n.user) && mask&(inventory.View|inventory.Comment) == inventory.View|inventory.Comment &&
		file != nil && file.Model != nil && !file.IsSymbolic() && !(n.singleFileShare && file == n.shareRoot)
	result := append(boolset.BooleanSet(nil), (*shareNavigatorCapability)...)
	boolset.Sets(map[NavigatorCapability]bool{
		NavigatorCapabilityCreateFile:     create,
		NavigatorCapabilityUploadFile:     create || mask&inventory.Modify != 0,
		NavigatorCapabilityRenameFile:     mask&inventory.Modify != 0,
		NavigatorCapabilityUpdateMetadata: mask&inventory.Modify != 0,
		NavigatorCapabilitySoftDelete:     mask&inventory.Remove != 0,
		NavigatorCapabilityComment:        comment,
	}, &result)
	return &result
}

func permitted(nav Navigator, file *File, permission int) bool {
	n, ok := nav.(*shareNavigator)
	return ok && n.rights(file)&permission != 0
}

// A folder operation must not bypass more restrictive rules on a descendant.
func checkSharedRemoval(ctx context.Context, n Navigator, root *File, limit int) error {
	if _, ok := n.(*shareNavigator); !ok || root.Type() != types.FileTypeFolder || root.IsRootFolder() {
		return nil
	}
	return n.Walk(ctx, []*File{root}, max(limit, 1), math.MaxInt32, func(files []*File, _ int) error {
		for _, file := range files {
			if !permitted(n, file, inventory.Remove) {
				return fs.ErrOwnerOnly
			}
		}
		return nil
	})
}
