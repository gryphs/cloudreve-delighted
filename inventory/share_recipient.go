package inventory

import (
	"context"
	"maps"

	"entgo.io/ent/dialect"
	"entgo.io/ent/dialect/sql"
	"github.com/cloudreve/Cloudreve/v4/ent"
	"github.com/cloudreve/Cloudreve/v4/ent/predicate"
	"github.com/cloudreve/Cloudreve/v4/ent/share"
	sr "github.com/cloudreve/Cloudreve/v4/ent/sharerecipient"
	"github.com/cloudreve/Cloudreve/v4/ent/user"
)

// replaceShareRecipients runs in the same transaction as the share write.
// An explicit denial has no index row. It still overrides a group grant
// when the list rechecks the current ACL.
func replaceShareRecipients(ctx context.Context, db *ent.Client, links []*ent.Share) error {
	if len(links) == 0 {
		return nil
	}
	ids := make([]int, 0, len(links))
	for _, link := range links {
		ids = append(ids, link.ID)
	}
	if _, err := db.ShareRecipient.Delete().Where(sr.ShareIDIn(ids...)).Exec(ctx); err != nil {
		return err
	}
	// Two SQL parameters per row. A migration batch can contain thousands
	// of explicit grants, even though a single share is limited to 100.
	const batchSize = 400
	var rows []*ent.ShareRecipientCreate
	for _, link := range links {
		if link.Props == nil {
			continue
		}
		for key, mask := range link.Props.Access {
			if key == "" || len(key) > 100 || key == "guest" || key == "everyone" || mask&View == 0 {
				continue
			}
			rows = append(rows, db.ShareRecipient.Create().SetShareID(link.ID).SetRecipient([]byte(key)))
			if len(rows) == batchSize {
				if err := db.ShareRecipient.CreateBulk(rows...).Exec(ctx); err != nil {
					return err
				}
				rows = rows[:0]
			}
		}
	}
	if len(rows) > 0 {
		return db.ShareRecipient.CreateBulk(rows...).Exec(ctx)
	}
	return nil
}

// backfillShareRecipients can restart after an interrupted migration. It reads
// the stored keys verbatim, without a hash encoder or a setting provider.
func backfillShareRecipients(ctx context.Context, db *ent.Client) error {
	const batchSize = 128
	for after := 0; ; {
		tx, err := db.Tx(ctx)
		if err != nil {
			return err
		}
		links, err := tx.Share.Query().Unique(false).
			Where(share.IDGT(after), share.PropsNotNil(), func(s *sql.Selector) {
				if s.Dialect() != dialect.SQLite {
					s.ForUpdate()
				}
			}).
			Select(share.FieldID, share.FieldProps).Order(ent.Asc(share.FieldID)).Limit(batchSize).All(ctx)
		if err == nil {
			err = replaceShareRecipients(ctx, tx.Client(), links)
		}
		if err != nil {
			_ = tx.Rollback()
			return err
		}
		if err = tx.Commit(); err != nil {
			return err
		}
		if len(links) < batchSize {
			return nil
		}
		after = links[len(links)-1].ID
	}
}

// Shares use soft deletion, so the foreign key cascade only covers eventual
// hard deletion. Remove the index immediately, also for deleted source files.
func deleteShares(ctx context.Context, db *ent.Client, scope ...predicate.Share) error {
	links := sharesBeforeDeletion(ctx, db, scope...)
	n, err := db.Share.Delete().Where(scope...).Exec(ctx)
	if err != nil || n == 0 {
		return err
	}
	notifyDeletedShares(ctx, links)
	scope = append(scope, share.DeletedAtNotNil())
	_, err = db.ShareRecipient.Delete().Where(sr.HasShareWith(scope...)).Exec(ctx)
	return err
}

// Both old and new explicit grants need to refresh their received lists.
// Do not forward the link, its password or recipient IDs to the browser.
func notifyShare(ctx context.Context, ownerID int, link, previous *ent.Share) {
	if !HasChangeSink(ctx) {
		return
	}
	change := Change{Kind: ChangeShares, OwnerID: ownerID, ShareID: link.ID}
	for _, s := range []*ent.Share{previous, link} {
		if s != nil && s.Props != nil && len(s.Props.Access) > 0 {
			change.Recipients = append(change.Recipients, maps.Clone(s.Props.Access))
		}
	}
	NotifyAfterCommit(ctx, change)
}

// Capture grants before cascading deletes remove the recipient index.
// Notification failures must not interfere with the underlying operation.
func sharesBeforeDeletion(ctx context.Context, db *ent.Client, scope ...predicate.Share) []*ent.Share {
	if !HasChangeSink(ctx) {
		return nil
	}
	links, err := db.Share.Query().Where(scope...).Select(share.FieldID, share.FieldProps).
		WithUser(func(q *ent.UserQuery) { q.Select(user.FieldID) }).All(ctx)
	if err != nil {
		return nil
	}
	return links
}

func notifyDeletedShares(ctx context.Context, links []*ent.Share) {
	for _, link := range links {
		if link.Edges.User != nil {
			notifyShare(ctx, link.Edges.User.ID, link, nil)
		}
	}
}
