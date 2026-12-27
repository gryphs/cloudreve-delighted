package share

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"sync/atomic"
	"testing"

	"github.com/cloudreve/Cloudreve/v4/application/dependency"
	"github.com/cloudreve/Cloudreve/v4/ent"
	"github.com/cloudreve/Cloudreve/v4/inventory"
	"github.com/cloudreve/Cloudreve/v4/inventory/types"
	"github.com/cloudreve/Cloudreve/v4/pkg/boolset"
	"github.com/cloudreve/Cloudreve/v4/pkg/cache"
	"github.com/cloudreve/Cloudreve/v4/pkg/conf"
	"github.com/cloudreve/Cloudreve/v4/pkg/hashid"
	"github.com/cloudreve/Cloudreve/v4/pkg/logging"
	"github.com/cloudreve/Cloudreve/v4/pkg/setting"
	"github.com/cloudreve/Cloudreve/v4/pkg/util"
	"github.com/gin-gonic/gin"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	"github.com/stripe/stripe-go/v85"
)

type checkoutProvider struct{ setting.Provider }

func (checkoutProvider) SiteURL(context.Context) *url.URL {
	return &url.URL{Scheme: "https", Host: "cloud.test"}
}

func (checkoutProvider) ShareSellerPercent(context.Context) int { return 65 }

// Exercise the real SDK's form encoding and response parsing against a local
// HTTPS server. The server is the sole endpoint for requests in this test.
func TestHostedCheckout(t *testing.T) {
	ctx := context.Background()
	db := newOrderDatabase(t)
	h, err := hashid.New("checkout")
	require.NoError(t, err)
	sc := inventory.NewShareClient(db, conf.SQLiteDB, h)
	kv := cache.NewMemoStore("", logging.NewConsoleLogger(logging.LevelError))
	dep := dependency.NewDependency(dependency.WithDbClient(db), dependency.WithKV(kv),
		dependency.WithShareClient(sc), dependency.WithHashIDEncoder(h),
		dependency.WithSettingClient(inventory.NewSettingClient(db, nil)), dependency.WithSettingProvider(checkoutProvider{}))
	for name, value := range map[string]string{
		"stripe_secret": "sk_test_local", "stripe_webhook": "whsec_local", "stripe_unit": "50",
		"stripe_currency": "usd", "stripe_enabled": "1",
	} {
		db.Setting.Create().SetName(name).SetValue(value).SaveX(ctx)
	}
	root := db.File.Create().SetName(inventory.RootFolderName).SetOwnerID(1).SetType(int(types.FileTypeFolder)).SaveX(ctx)
	source := db.File.Create().SetName("confidential.txt").SetParent(root).SetOwnerID(1).SetType(int(types.FileTypeFile)).SaveX(ctx)
	link := db.Share.Create().SetUserID(1).SetFile(source).SetPassword("private").SetProps(&types.ShareProps{Price: 10}).SaveX(ctx)
	var permission boolset.BooleanSet
	boolset.Set(types.GroupPermissionShareDownload, true, &permission)
	guest := &ent.User{Edges: ent.UserEdges{Group: &ent.Group{Permissions: &permission}}}
	buyer := db.User.Create().SetGroupID(1).SetEmail("buyer@example.org").SetNick("buyer").SetCredits(20).SaveX(ctx)
	buyer.Edges = guest.Edges

	var creates, expired atomic.Int32
	var paid atomic.Bool
	const checkoutURL = "https://checkout.test/checkout"
	back := "https://cloud.test/s/" + hashid.EncodeShareID(h, link.ID)
	srv := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		assert.Equal(t, "Bearer sk_test_local", r.Header.Get("Authorization"))
		w.Header().Set("Content-Type", "application/json")
		reply := gin.H{"object": "checkout.session", "mode": "payment", "id": "cs_first", "status": "open", "url": checkoutURL}
		switch r.Method + " " + r.URL.Path {
		case "POST /v1/checkout/sessions":
			assert.NotEmpty(t, r.Header.Get("Idempotency-Key"))
			assert.NoError(t, r.ParseForm())
			assert.Equal(t, "payment", r.Form.Get("mode"))
			assert.Equal(t, "usd", r.Form.Get("line_items[0][price_data][currency]"))
			assert.Equal(t, "500", r.Form.Get("line_items[0][price_data][unit_amount]"))
			assert.Equal(t, "1", r.Form.Get("line_items[0][quantity]"))
			assert.Equal(t, back+"?checkout=return", r.Form.Get("success_url"))
			assert.Equal(t, back+"?checkout=cancel", r.Form.Get("cancel_url"))
			assert.NotContains(t, r.Form.Encode(), source.Name)
			assert.NotContains(t, r.Form.Encode(), "private")
			if creates.Add(1) > 1 {
				reply["id"] = "cs_second"
			}
		case "GET /v1/checkout/sessions/cs_first":
		case "POST /v1/checkout/sessions/cs_first/expire":
			expired.Add(1)
			reply["status"] = "expired"
		case "GET /v1/checkout/sessions/cs_second":
			reply["id"] = "cs_second"
			if paid.Load() {
				reply["status"], reply["payment_status"] = "complete", "paid"
				reply["amount_total"], reply["currency"] = 500, "usd"
			}
		default:
			t.Errorf("unexpected provider request: %s %s", r.Method, r.URL.Path)
			w.WriteHeader(404)
		}
		_ = json.NewEncoder(w).Encode(reply)
	}))
	defer srv.Close()
	old := stripe.GetBackend(stripe.APIBackend)
	defer stripe.SetBackend(stripe.APIBackend, old)
	stripe.SetBackend(stripe.APIBackend, stripe.GetBackendWithConfig(stripe.APIBackend, &stripe.BackendConfig{
		URL: stripe.String(srv.URL), HTTPClient: srv.Client(), MaxNetworkRetries: stripe.Int64(0),
	}))

	post := func(actor *ent.User, receipt *http.Cookie, price int, cancel bool) (*gin.Context, *httptest.ResponseRecorder) {
		w := httptest.NewRecorder()
		c, engine := gin.CreateTestContext(w)
		engine.ContextWithFallback = true
		body := fmt.Sprintf(`{"price":%d,"amount":500,"currency":"usd","password":"private","cancel":%t}`, price, cancel)
		c.Request = httptest.NewRequest("POST", "https://cloud.test/api/v4/share/checkout", strings.NewReader(body))
		if receipt != nil {
			c.Request.AddCookie(receipt)
		}
		c.Request.RemoteAddr = fmt.Sprintf("192.0.2.%d:8000", actor.ID+1)
		util.WithValue(c, dependency.DepCtx{}, dep)
		util.WithValue(c, inventory.UserCtx{}, actor)
		util.WithValue(c, hashid.ObjectIDCtx{}, link.ID)
		Receipt(c)
		return c, w
	}
	c, _ := post(buyer, nil, 9, false)
	_, err = Checkout(c)
	require.Error(t, err)
	require.Zero(t, creates.Load())

	c, _ = post(buyer, nil, 10, false)
	res, err := Checkout(c)
	require.NoError(t, err)
	require.Equal(t, gin.H{"url": checkoutURL}, res)
	c, _ = post(buyer, nil, 10, false)
	_, err = Checkout(c)
	require.NoError(t, err)
	require.EqualValues(t, 1, creates.Load())
	require.False(t, inventory.Purchased(c, sc, link.ID, buyer.ID))
	c, _ = post(buyer, nil, 10, false)
	require.Error(t, Purchase(c))
	require.EqualValues(t, 20, db.User.GetX(ctx, buyer.ID).Credits)
	c, _ = post(buyer, nil, 10, true)
	res, err = Checkout(c)
	require.NoError(t, err)
	require.Equal(t, gin.H{"cancelled": true}, res)
	require.EqualValues(t, 1, expired.Load())
	require.Zero(t, db.Purchase.Query().CountX(ctx))

	c, w := post(guest, nil, 10, false)
	_, err = Checkout(c)
	require.NoError(t, err)
	cookies := w.Result().Cookies()
	require.Len(t, cookies, 1)
	ticket := cookies[0]
	require.Equal(t, ticketCookie, ticket.Name)
	require.True(t, ticket.HttpOnly && ticket.Secure)
	require.Equal(t, http.SameSiteLaxMode, ticket.SameSite)
	require.Equal(t, "/", ticket.Path)
	row := db.Purchase.Query().OnlyX(ctx)
	require.Equal(t, ticketDigest(ticket.Value), row.TicketHash)
	require.EqualValues(t, 2, creates.Load())
	paid.Store(true)
	for range 2 {
		c, _ = post(guest, ticket, 10, false)
		res, err = Checkout(c)
		require.NoError(t, err)
		require.Equal(t, gin.H{"paid": true}, res)
		require.True(t, inventory.Purchased(c, sc, link.ID, 0))
	}
	require.EqualValues(t, 6, db.User.GetX(ctx, 1).Credits)
	require.False(t, inventory.Purchased(ctx, sc, link.ID, buyer.ID))
	require.False(t, inventory.Purchased(ctx, sc, link.ID, 0))
}
