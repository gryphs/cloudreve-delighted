package inventory

import (
	"context"
	"maps"
	"time"

	"entgo.io/ent/dialect/sql"
	"github.com/cloudreve/Cloudreve/v4/ent"
	"github.com/cloudreve/Cloudreve/v4/ent/file"
	"github.com/cloudreve/Cloudreve/v4/ent/share"
	"github.com/cloudreve/Cloudreve/v4/inventory/types"
	"github.com/samber/lo"
)

// ChangeKind names a view to re-read using its normal, authorized API.
type ChangeKind string

const (
	ChangeFiles      ChangeKind = "files"
	ChangeDiscussion ChangeKind = "discussion"
	ChangeShares     ChangeKind = "shares"
	ChangeReceived   ChangeKind = "received"
	ChangeStarred    ChangeKind = "starred"
	ChangeRecent     ChangeKind = "recent"
	ChangePins       ChangeKind = "pins"
	ChangeStorage    ChangeKind = "storage"
	ChangeLinks      ChangeKind = "links"
	ChangeLogout     ChangeKind = "logout"
)

// Change is internal routing data only. It never goes on the wire. Paths
// are leaf-first snapshots so a move or deletion can invalidate the old
// location even when its database rows no longer exist.
type Change struct {
	Kind             ChangeKind
	OwnerID, ShareID int
	Path             []ChangeNode
	Recipients       []types.AccessRules
	SessionID        string
}

type ChangeNode struct {
	ID     int
	Access types.AccessRules
}

func SnapshotNode(f *ent.File) ChangeNode {
	n := ChangeNode{ID: f.ID}
	if f.Props != nil {
		n.Access = maps.Clone(f.Props.Access)
	}
	return n
}

type changeSinkKey struct{}

type ChangeSink interface {
	Active() bool
	Publish(Change)
}

// WithChangeSink lets HTTP handlers and workers share the master's hub
// without making inventory depend on the file manager.
func WithChangeSink(ctx context.Context, sink ChangeSink) context.Context {
	return context.WithValue(ctx, changeSinkKey{}, sink)
}

func HasChangeSink(ctx context.Context) bool {
	sink, ok := ctx.Value(changeSinkKey{}).(ChangeSink)
	return ok && sink.Active()
}

func NotifyAfterCommit(ctx context.Context, change Change) {
	if sink, ok := ctx.Value(changeSinkKey{}).(ChangeSink); ok {
		AfterCommit(ctx, func() { sink.Publish(change) })
	}
}

// notifyFileRows covers administration and blob operations that bypass
// DBFS. Resolve ancestors in batches so shares get the same ACL checks as
// normal file manager changes. Incomplete paths still reach the owner.
func notifyFileRows(ctx context.Context, db *ent.Client, files []*ent.File) {
	if !HasChangeSink(ctx) {
		return
	}
	for _, batch := range lo.Chunk(files, 400) {
		nodes, _ := loadFileAncestry(ctx, db, batch, true, true)
		for _, f := range batch {
			change := Change{Kind: ChangeFiles, OwnerID: f.OwnerID}
			seen := make(map[int]bool)
			for p := f; p != nil && !seen[p.ID] && p.OwnerID == f.OwnerID; p = nodes[p.FileChildren] {
				seen[p.ID] = true
				change.Path = append(change.Path, SnapshotNode(p))
			}
			NotifyAfterCommit(ctx, change)
		}
	}
}

// Read the recipient index outside the write transaction. An unavailable
// index must not roll back a successful change to the files themselves.
func afterSourceChange(ctx context.Context, fc FileClient, notify func(context.Context, *ent.Client)) {
	if !HasChangeSink(ctx) {
		return
	}
	db := fc.GetClient()
	if tx := txFromContext(ctx); tx != nil && tx.client != nil {
		db = tx.client
	}
	AfterCommit(ctx, func() {
		ctx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 2*time.Second)
		defer cancel()
		notify(ctx, db)
	})
}

func notifyRecipients(ctx context.Context, link *ent.Share) {
	if link.Props != nil {
		NotifyAfterCommit(ctx, Change{Kind: ChangeReceived, Recipients: []types.AccessRules{link.Props.Access}})
	}
}

// Source names and availability appear in explicitly granted share lists.
func NotifyShareSources(ctx context.Context, fc FileClient, ids ...int) {
	if len(ids) == 0 {
		return
	}
	afterSourceChange(ctx, fc, func(ctx context.Context, db *ent.Client) {
		for _, batch := range lo.Chunk(ids, 400) {
			links, err := db.Share.Query().Select(share.FieldProps).Where(share.HasRecipients(), func(s *sql.Selector) {
				s.Where(sql.InInts(s.C(share.FileColumn), batch...))
			}).All(ctx)
			if err != nil {
				return
			}
			for _, link := range links {
				notifyRecipients(ctx, link)
			}
		}
	})
}

// A single-file share also inherits the ACL of its virtual parent.
func NotifyShareParentACL(ctx context.Context, fc FileClient, parent int) {
	afterSourceChange(ctx, fc, func(ctx context.Context, db *ent.Client) {
		links, err := db.Share.Query().Select(share.FieldProps).Where(share.HasRecipients(),
			share.HasFileWith(file.FileChildren(parent), file.Type(int(types.FileTypeFile)))).All(ctx)
		if err == nil {
			for _, link := range links {
				notifyRecipients(ctx, link)
			}
		}
	})
}

// Moving a directory to or from the trash changes the availability of
// links to its descendants. Walk up from granted sources in bounded pages
// instead of scanning the (potentially much larger) deleted tree.
func NotifyShareSubtrees(ctx context.Context, fc FileClient, owner int, folders []int) {
	if len(folders) == 0 {
		return
	}
	afterSourceChange(ctx, fc, func(ctx context.Context, db *ent.Client) {
		const pageSize = 200
		roots := lo.SliceToMap(folders, func(id int) (int, bool) { return id, true })
		for cursor := 0; ; {
			links, err := db.Share.Query().Where(share.HasRecipients(), share.IDGT(cursor), func(s *sql.Selector) {
				s.Where(sql.EQ(s.C(share.UserColumn), owner))
			}).Select(share.FieldID, share.FieldProps).WithFile(func(q *ent.FileQuery) {
				q.Select(file.FieldID, file.FieldFileChildren, file.FieldOwnerID)
			}).Order(ent.Asc(share.FieldID)).Limit(pageSize).All(ctx)
			if err != nil || len(links) == 0 {
				return
			}
			sources := make([]*ent.File, 0, len(links))
			for _, link := range links {
				if source := link.Edges.File; source != nil && source.OwnerID == owner {
					sources = append(sources, source)
				}
			}
			nodes, err := fileAncestry(ctx, db, sources, false)
			if err != nil {
				return
			}
			for _, link := range links {
				seen := make(map[int]bool)
				for p := link.Edges.File; p != nil && p.OwnerID == owner && !seen[p.ID]; p = nodes[p.FileChildren] {
					if roots[p.ID] {
						notifyRecipients(ctx, link)
						break
					}
					seen[p.ID] = true
				}
			}
			if len(links) < pageSize {
				return
			}
			cursor = links[len(links)-1].ID
		}
	})
}
