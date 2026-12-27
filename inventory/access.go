package inventory

import (
	"context"
	"strings"

	"github.com/cloudreve/Cloudreve/v4/ent"
	"github.com/cloudreve/Cloudreve/v4/ent/file"
	"github.com/cloudreve/Cloudreve/v4/ent/purchase"
	"github.com/cloudreve/Cloudreve/v4/inventory/types"
	"github.com/cloudreve/Cloudreve/v4/pkg/hashid"
)

const (
	View = 1 << iota
	Create
	Modify
	Remove
	Comment
)

const allRights = View | Create | Modify | Remove | Comment

func Rights(r types.AccessRules, u *ent.User, h hashid.Encoder) int {
	if len(r) == 0 {
		return View
	}
	if IsAnonymousUser(u) {
		return r["guest"] & (allRights &^ Comment)
	}
	if v, ok := r[hashid.EncodeUserID(h, u.ID)]; ok {
		return v & allRights
	}
	if v, ok := r["group:"+hashid.EncodeGroupID(h, u.GroupUsers)]; ok {
		return v & allRights
	}
	return r["everyone"] & allRights
}

// GuestReceipt carries a one-way digest of the authenticated browser's receipt.
type GuestReceipt struct{}

func Purchased(ctx context.Context, sc ShareClient, id, uid int) bool {
	q := sc.GetClient().Purchase.Query().Where(purchase.Link(id), purchase.Paid(true))
	if uid > 0 {
		q.Where(purchase.Buyer(uid))
	} else {
		ticket, _ := ctx.Value(GuestReceipt{}).(string)
		if ticket == "" {
			return false
		}
		q.Where(purchase.BuyerIsNil(), purchase.TicketHash(ticket))
	}
	ok, err := q.Exist(ctx)
	return ok && err == nil
}

func CanViewShare(s *ent.Share, u *ent.User, h hashid.Encoder) bool {
	if s == nil || u == nil || s.Edges.File == nil {
		return false
	}
	if s.Edges.File.OwnerID == u.ID {
		return true
	}
	if s.Props != nil && Rights(s.Props.Access, u, h)&View == 0 {
		return false
	}
	props := s.Edges.File.Props
	return props == nil || Rights(props.Access, u, h)&View != 0
}

type ActivityCtx struct{}

func RecordFile(ctx context.Context, id int, action string) {
	RecordActivity(ctx, id, action)
}

func RecordActivity(ctx context.Context, id int, action string) {
	if record, ok := ctx.Value(ActivityCtx{}).(func(int, string)); ok {
		record(id, action)
	}
}

func FreeShares(u *ent.User) bool {
	return u != nil && u.Edges.Group != nil && u.Edges.Group.Settings != nil && u.Edges.Group.Settings.FreeShares
}

func ValidRules(u *ent.User, r types.AccessRules, h hashid.Encoder) bool {
	if u == nil || u.Edges.Group == nil || len(r) > 100 {
		return false
	}
	if r["guest"]&Comment != 0 {
		return false
	}
	if u.Edges.Group.Settings != nil && u.Edges.Group.Settings.RestrictGuests && r["guest"] & ^View != 0 {
		return false
	}
	for k, mask := range r {
		if len(k) > 100 || k == "" || mask < 0 || mask > allRights || mask > 0 && mask&View == 0 {
			return false
		}
		if k == "guest" || k == "everyone" {
			continue
		}
		key, kind := k, hashid.UserID
		if group, ok := strings.CutPrefix(k, "group:"); ok {
			key, kind = group, hashid.GroupID
		}
		if id, err := h.Decode(key, kind); err != nil || id <= 0 {
			return false
		}
	}
	return true
}

// CanOpenShare also checks ancestors before publishing share details or taking
// payment. Soft deletion detaches a folder, leaving descendants and their links
// intact. The file navigator checks the same path while resolving a share.
func CanOpenShare(ctx context.Context, sc ShareClient, s *ent.Share, u *ent.User, h hashid.Encoder) bool {
	if !CanViewShare(s, u, h) {
		return false
	}
	source := s.Edges.File
	current := source
	seen := map[int]bool{source.ID: true}
	for current.FileChildren != 0 {
		if seen[current.FileChildren] {
			return false
		}
		seen[current.FileChildren] = true
		fields := []string{file.FieldID, file.FieldFileChildren, file.FieldName}
		single := current == source && types.FileType(source.Type) == types.FileTypeFile
		if single {
			fields = append(fields, file.FieldProps)
		}
		parent, err := sc.GetClient().File.Query().Where(file.ID(current.FileChildren), file.OwnerID(source.OwnerID)).
			Select(fields...).Only(ctx)
		if err != nil {
			return false
		}
		if single && source.OwnerID != u.ID && parent.Props != nil && Rights(parent.Props.Access, u, h)&View == 0 {
			return false
		}
		current = parent
	}
	return current != source && current.Name == RootFolderName
}
