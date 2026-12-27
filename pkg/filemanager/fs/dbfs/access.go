package dbfs

import (
	"github.com/cloudreve/Cloudreve/v4/inventory"
	"github.com/cloudreve/Cloudreve/v4/pkg/boolset"
)

func (n *shareNavigator) rights(file *File) int {
	mask := inventory.View
	if n.share != nil && n.share.Props != nil {
		mask = inventory.Rights(n.share.Props.Access, n.user, n.hasher)
	}
	if n.singleFileShare {
		mask &= inventory.View | inventory.Modify
	}
	if n.owner != nil && n.owner.ID == n.user.ID {
		return mask | inventory.View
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
	result := append(boolset.BooleanSet(nil), (*shareNavigatorCapability)...)
	boolset.Sets(map[NavigatorCapability]bool{
		NavigatorCapabilityCreateFile:     mask&inventory.Create != 0,
		NavigatorCapabilityUploadFile:     mask&(inventory.Create|inventory.Modify) != 0,
		NavigatorCapabilityRenameFile:     mask&inventory.Modify != 0,
		NavigatorCapabilityUpdateMetadata: mask&inventory.Modify != 0,
		NavigatorCapabilitySoftDelete:     mask&inventory.Remove != 0,
	}, &result)
	return &result
}

func permitted(nav Navigator, file *File, permission int) bool {
	n, ok := nav.(*shareNavigator)
	return ok && n.rights(file)&permission != 0
}
