package inventory

import (
	"context"
	"github.com/cloudreve/Cloudreve/v4/ent"
	"github.com/cloudreve/Cloudreve/v4/ent/purchase"
	"github.com/cloudreve/Cloudreve/v4/inventory/types"
	"github.com/cloudreve/Cloudreve/v4/pkg/hashid"
)

const (
	View = 1 << iota
	Create
	Modify
	Remove
)

func Rights(r types.AccessRules, u *ent.User, h hashid.Encoder) int {
	if len(r) == 0 {
		return View
	}
	if IsAnonymousUser(u) {
		return r["guest"] & 15
	}
	if v, ok := r[hashid.EncodeUserID(h, u.ID)]; ok {
		return v & 15
	}
	if v, ok := r["group:"+hashid.EncodeGroupID(h, u.GroupUsers)]; ok {
		return v & 15
	}
	return r["everyone"] & 15
}
func Purchased(ctx context.Context, sc ShareClient, id, uid int) bool {
	ok, err := sc.GetClient().Purchase.Query().Where(purchase.Link(id), purchase.Buyer(uid)).Exist(ctx)
	return ok && err == nil
}

type ActivityCtx struct{}

func RecordFile(ctx context.Context, id int, action string) {
	if record, ok := ctx.Value(ActivityCtx{}).(func(int, string)); ok {
		record(id, action)
	}
}

func FreeShares(u *ent.User) bool {
	return u != nil && u.Edges.Group != nil && u.Edges.Group.Settings != nil && u.Edges.Group.Settings.FreeShares
}

func ValidRules(u *ent.User, r types.AccessRules) bool {
	if u.Edges.Group.Settings != nil && u.Edges.Group.Settings.RestrictGuests && r["guest"] & ^View != 0 {
		return false
	}
	for k, mask := range r {
		if len(k) > 100 || k == "" || mask < 0 || mask > 15 || mask > 0 && mask&View == 0 {
			return false
		}
	}
	return true
}
