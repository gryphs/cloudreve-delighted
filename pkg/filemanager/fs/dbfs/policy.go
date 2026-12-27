package dbfs

import (
	"context"
	"encoding/json"
	"fmt"
	"github.com/cloudreve/Cloudreve/v4/ent"
	"github.com/cloudreve/Cloudreve/v4/inventory"
	"github.com/cloudreve/Cloudreve/v4/inventory/types"
	"github.com/cloudreve/Cloudreve/v4/pkg/filemanager/fs"
	"github.com/cloudreve/Cloudreve/v4/pkg/hashid"
	"math/rand/v2"
	"slices"
)

type TransferPolicy struct{}

func AllowedPolicy(g *ent.Group, id int) bool {
	return g != nil && id > 0 && (g.StoragePolicyID == id || g.Settings != nil && slices.Contains(g.Settings.PolicyIDs, id))
}

func (f *DBFS) resolvePolicy(ctx context.Context, file *File, sc inventory.StoragePolicyClient, g *ent.Group) (*ent.StoragePolicy, error) {
	id, _ := ctx.Value(TransferPolicy{}).(int)
	if id != 0 && !AllowedPolicy(g, id) {
		return nil, fs.ErrOwnerOnly
	}
	for p := file; id == 0 && p != nil; p = p.Parent {
		if props := p.Model.Props; props != nil && AllowedPolicy(g, props.PreferredPolicy) {
			id = props.PreferredPolicy
		}
	}
	if id == 0 {
		id = g.StoragePolicyID
	}
	policy, err := sc.GetPolicyByID(ctx, id)
	if err != nil || policy.Type != "load_balance" {
		return policy, err
	}
	if policy.Settings == nil {
		return nil, fmt.Errorf("missing load balancer settings")
	}
	total := 0
	for _, item := range policy.Settings.Children {
		if item.Weight < 1 || item.Weight > 1000000 || total > 1000000000 {
			return nil, fmt.Errorf("invalid policy weight")
		}
		total += item.Weight
	}
	if total == 0 {
		return nil, fmt.Errorf("no child policies")
	}
	slot := rand.IntN(total)
	for _, item := range policy.Settings.Children {
		slot -= item.Weight
		if slot < 0 {
			child, err := sc.GetPolicyByID(ctx, item.ID)
			if err != nil {
				return nil, err
			}
			if child.Type == "load_balance" {
				return nil, fmt.Errorf("nested load balancer")
			}
			return child, nil
		}
	}
	return nil, fmt.Errorf("invalid policy")
}

// Seed only public, free shares when a user's home directory is first created.
func (f *DBFS) seedShares(ctx context.Context, root *ent.File) {
	db := f.fileClient.GetClient()
	raw, err := inventory.NewSettingClient(db, nil).Get(ctx, "default_symbolics")
	var ids []int
	if err != nil || json.Unmarshal([]byte(raw), &ids) != nil {
		return
	}
	ctx = context.WithValue(ctx, inventory.LoadShareFile{}, true)
	ctx = context.WithValue(ctx, inventory.LoadShareUser{}, true)
	for _, id := range ids {
		s, err := f.shareClient.GetByID(ctx, id)
		if err != nil || inventory.IsValidShare(s) != nil || s.Password != "" || s.Props != nil && s.Props.Price != 0 || !inventory.CanOpenShare(ctx, f.shareClient, s, f.user, f.hasher) {
			continue
		}
		src := s.Edges.File
		uri, _ := fs.NewUriFromString(fs.NewShareUri(hashid.EncodeShareID(f.hasher, s.ID), ""))
		if types.FileType(src.Type) == types.FileTypeFile {
			uri = uri.Join(src.Name)
		}
		tx, err := db.Tx(ctx)
		if err != nil {
			return
		}
		link, err := tx.File.Create().SetOwnerID(root.OwnerID).SetParentID(root.ID).SetName(src.Name).SetType(src.Type).SetIsSymbolic(true).Save(ctx)
		if err == nil {
			err = tx.Metadata.Create().SetFileID(link.ID).SetName("sys:shared_redirect").SetValue(uri.String()).SetIsPublic(true).Exec(ctx)
		}
		if err != nil {
			tx.Rollback()
			continue
		}
		if err = tx.Commit(); err != nil {
			f.l.Warning("Failed to create shortcut: %s", err)
		}
	}
}
