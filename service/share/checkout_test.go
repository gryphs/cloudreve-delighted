package share

import (
	"context"
	"encoding/json"
	"fmt"
	"testing"
	"time"

	"github.com/cloudreve/Cloudreve/v4/ent"
	_ "github.com/cloudreve/Cloudreve/v4/ent/runtime"
	"github.com/cloudreve/Cloudreve/v4/inventory"
	"github.com/cloudreve/Cloudreve/v4/pkg/boolset"
	"github.com/cloudreve/Cloudreve/v4/pkg/conf"
	"github.com/stretchr/testify/require"
	"github.com/stripe/stripe-go/v85"
	"github.com/stripe/stripe-go/v85/webhook"
)

func newOrderDatabase(t *testing.T) *ent.Client {
	t.Helper()
	ctx := context.Background()
	db, err := ent.Open("sqlite3", fmt.Sprintf("file:checkout-%d?mode=memory&cache=shared", time.Now().UnixNano()))
	require.NoError(t, err)
	t.Cleanup(func() { require.NoError(t, db.Close()) })
	require.NoError(t, db.Schema.Create(ctx))
	group, err := db.Group.Create().SetName("test").SetPermissions(&boolset.BooleanSet{}).Save(ctx)
	require.NoError(t, err)
	require.NoError(t, db.User.Create().SetGroupID(group.ID).SetNick("seller").SetEmail("seller@example.org").Exec(ctx))
	return db
}

func TestCheckoutGrant(t *testing.T) {
	db := newOrderDatabase(t)
	ctx := context.Background()
	sc := inventory.NewShareClient(db, conf.SQLiteDB, nil)
	first := context.WithValue(ctx, inventory.GuestReceipt{}, ticketDigest("alice"))
	second := context.WithValue(ctx, inventory.GuestReceipt{}, ticketDigest("bob"))
	order := func(id, cookie string) {
		require.NoError(t, db.Purchase.Create().SetCost(10).SetAmount(500).SetLink(3).SetPaid(false).SetSeller(1).SetSellerPercent(67).SetCurrency("usd").SetSessionID(id).SetTicketHash(ticketDigest(cookie)).Exec(ctx))
	}
	order("cs_test_a", "alice")
	order("cs_test_b", "bob")
	session := &stripe.CheckoutSession{
		ID: "cs_test_a", Mode: "payment", Status: "complete", PaymentStatus: "unpaid", AmountTotal: 500, Currency: "usd",
	}
	require.Error(t, settle(ctx, db, session))
	session.PaymentStatus = "paid"
	session.AmountTotal = 499
	require.Error(t, settle(ctx, db, session))
	session.AmountTotal = 500
	session.Currency = "eur"
	require.Error(t, settle(ctx, db, session))
	require.False(t, inventory.Purchased(first, sc, 3, 0))
	session.Currency = "usd"
	require.NoError(t, settle(ctx, db, session))
	require.NoError(t, settle(ctx, db, session))
	require.True(t, inventory.Purchased(first, sc, 3, 0))
	require.False(t, inventory.Purchased(second, sc, 3, 0))
	require.False(t, inventory.Purchased(ctx, sc, 3, 0))
	require.False(t, inventory.Purchased(first, sc, 3, 2))
	require.False(t, inventory.Purchased(first, sc, 4, 0))
	seller, err := db.User.Get(ctx, 1)
	require.NoError(t, err)
	require.EqualValues(t, 6, seller.Credits)
	require.NoError(t, expire(ctx, db, "cs_test_a"))
	require.NoError(t, expire(ctx, db, "cs_test_b"))
	require.True(t, inventory.Purchased(first, sc, 3, 0))
	require.Equal(t, 1, db.Purchase.Query().CountX(ctx))
}

func TestStripeWebhook(t *testing.T) {
	db := newOrderDatabase(t)
	ctx := context.Background()
	sc := inventory.NewShareClient(db, conf.SQLiteDB, nil)
	require.NoError(t, db.Purchase.Create().SetBuyer(2).SetCost(50).SetAmount(500).SetLink(3).SetPaid(false).SetSeller(1).SetCurrency("usd").SetSessionID("cs_test").Exec(ctx))
	payload := []byte(`{"id":"evt_local","type":"checkout.session.completed","data":{"object":{"id":"cs_test","mode":"payment","status":"complete","payment_status":"paid","amount_total":500,"currency":"usd"}}}`)
	sample := webhook.UnsignedPayload{Payload: payload, Secret: "whsec_fixture"}
	signed := webhook.GenerateTestSignedPayload(&sample)
	_, err := verifyEvent(payload, signed.Header, "wrong")
	require.Error(t, err)
	_, err = verifyEvent(append(payload, ' '), signed.Header, sample.Secret)
	require.Error(t, err)
	sample.Timestamp = time.Now().Add(-1 * time.Hour)
	stale := webhook.GenerateTestSignedPayload(&sample)
	_, err = verifyEvent(payload, stale.Header, sample.Secret)
	require.Error(t, err)
	event, err := verifyEvent(payload, signed.Header, sample.Secret)
	require.NoError(t, err)
	require.NoError(t, handleEvent(ctx, db, event))
	require.NoError(t, handleEvent(ctx, db, event))
	require.True(t, inventory.Purchased(ctx, sc, 3, 2))
	require.False(t, inventory.Purchased(ctx, sc, 3, 3))
	row := db.Purchase.Query().OnlyX(ctx)
	bytes, err := json.Marshal(row)
	require.NoError(t, err)
	require.NotContains(t, string(bytes), "cs_test")
	require.EqualValues(t, 50, db.User.GetX(ctx, 1).Credits)
}

func TestUnsuccessfulCreditRollsBackPurchase(t *testing.T) {
	db := newOrderDatabase(t)
	ctx := context.Background()
	sc := inventory.NewShareClient(db, conf.SQLiteDB, nil)
	require.NoError(t, db.Purchase.Create().SetBuyer(2).SetCost(2).SetAmount(100).SetLink(3).SetPaid(false).SetSeller(1).SetCurrency("usd").SetSessionID("cs_test").Exec(ctx))
	db.User.UpdateOneID(1).SetCredits(maxCredits).SaveX(ctx)
	session := &stripe.CheckoutSession{ID: "cs_test", Mode: "payment", Status: "complete", PaymentStatus: "paid", AmountTotal: 100, Currency: "usd"}
	require.Error(t, settle(ctx, db, session))
	require.False(t, inventory.Purchased(ctx, sc, 3, 2))
	require.EqualValues(t, maxCredits, db.User.GetX(ctx, 1).Credits)
	db.User.UpdateOneID(1).SetCredits(0).SaveX(ctx)
	require.NoError(t, settle(ctx, db, session))
	require.True(t, inventory.Purchased(ctx, sc, 3, 2))
}

func TestCheckoutAmount(t *testing.T) {
	cfg := checkoutConfig{key: "sk_test", secret: "whsec_test", unit: 10, currency: "usd"}
	require.Zero(t, cfg.amount(1))
	cfg.enabled = true
	require.EqualValues(t, 500, cfg.amount(50))
	require.Zero(t, cfg.amount(0))
	require.Zero(t, cfg.amount(1000000000))
	cfg.unit = -1
	require.Zero(t, cfg.amount(5))
}
