package share

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/cloudreve/Cloudreve/v4/application/dependency"
	"github.com/cloudreve/Cloudreve/v4/ent"
	"github.com/cloudreve/Cloudreve/v4/ent/purchase"
	"github.com/cloudreve/Cloudreve/v4/inventory"
	"github.com/cloudreve/Cloudreve/v4/inventory/types"
	"github.com/cloudreve/Cloudreve/v4/pkg/hashid"
	"github.com/cloudreve/Cloudreve/v4/pkg/serializer"
	"github.com/cloudreve/Cloudreve/v4/pkg/util"
	"github.com/gin-gonic/gin"
	"github.com/stripe/stripe-go/v85"
	"github.com/stripe/stripe-go/v85/webhook"
)

var (
	errUnavailable = serializer.NewError(serializer.CodeNoPermissionErr, "分享不可购买或价格已变更", nil)
	errCheckout    = serializer.NewError(serializer.CodeInternalSetting, "支付服务暂不可用，请稍后重试", nil)
)

type purchaseRequest struct {
	Price    int64  `json:"price" binding:"required,min=1,max=1000000000"`
	Password string `json:"password" binding:"max=32"`
}

// Check the same password, expiry, user group and access rules as the share navigator
// before reserving a checkout or debiting any balance.
func (r purchaseRequest) validate(ctx context.Context, sc inventory.ShareClient, id int, u *ent.User, h hashid.Encoder) (*ent.Share, error) {
	ctx = context.WithValue(ctx, inventory.LoadShareFile{}, true)
	ctx = context.WithValue(ctx, inventory.LoadShareUser{}, true)
	s, err := sc.GetByID(ctx, id)
	if err != nil || inventory.IsValidShare(s) != nil || s.Password != r.Password ||
		s.Props == nil || s.Props.Price != r.Price || s.Edges.User.ID == u.ID ||
		!u.Edges.Group.Permissions.Enabled(int(types.GroupPermissionShareDownload)) ||
		inventory.FreeShares(u) || !inventory.CanOpenShare(ctx, sc, s, u, h) {
		return nil, errUnavailable
	}
	return s, nil
}

type checkoutConfig struct {
	key, secret, currency string
	unit                  int64
	enabled               bool
}

func checkoutSettings(c *gin.Context) checkoutConfig {
	d := dependency.FromContext(c)
	values, err := d.SettingClient().Gets(c, []string{"stripe_enabled", "stripe_secret", "stripe_webhook", "stripe_currency", "stripe_unit"})
	if err != nil {
		return checkoutConfig{}
	}
	unit, _ := strconv.ParseInt(values["stripe_unit"], 10, 64)
	currency := strings.ToLower(values["stripe_currency"])
	switch currency {
	case "usd", "eur", "cny", "hkd", "gbp":
	default:
		currency = ""
	}
	return checkoutConfig{key: values["stripe_secret"], secret: values["stripe_webhook"], currency: currency, unit: unit,
		enabled: values["stripe_enabled"] == "1" && d.SettingProvider().SiteURL(c).Scheme == "https"}
}

func (cfg checkoutConfig) amount(price int64) int64 {
	if !cfg.enabled || cfg.key == "" || cfg.secret == "" || cfg.currency == "" ||
		cfg.unit < 1 || cfg.unit > 99999999 || price < 1 || price > 99999999/cfg.unit {
		return 0
	}
	return price * cfg.unit
}

const ticketCookie = "__Host-cr_paid_shares"

// A random browser receipt stays in a secure cookie. Store only its digest.
func ticketDigest(ticket string) string { return fmt.Sprintf("%x", sha256.Sum256([]byte(ticket))) }

func Receipt(c *gin.Context) {
	if value, err := c.Cookie(ticketCookie); err == nil && len(value) >= 26 && len(value) <= 128 {
		util.WithValue(c, inventory.GuestReceipt{}, ticketDigest(value))
	}
	c.Next()
}

func checkoutRecord(c *gin.Context, db *ent.Client, link, uid int, ticket string) (*ent.Purchase, error) {
	q := db.Purchase.Query().Where(purchase.Link(link))
	if uid > 0 {
		q.Where(purchase.Buyer(uid))
	} else {
		if ticket == "" {
			return nil, nil
		}
		q.Where(purchase.TicketHash(ticket), purchase.BuyerIsNil())
	}
	p, err := q.Only(c)
	if ent.IsNotFound(err) {
		return nil, nil
	}
	return p, err
}

type checkoutRequest struct {
	Cancel bool `json:"cancel"`
	purchaseRequest
	Amount   int64  `json:"amount" binding:"required,min=1,max=99999999"`
	Currency string `json:"currency" binding:"required,len=3"`
}

// Checkout never passes the original file name, share password or guest receipt
// to the payment provider. Only a verified Checkout Session can grant access.
func Checkout(c *gin.Context) (any, error) {
	d := dependency.FromContext(c)
	u := inventory.UserFromContext(c)
	cfg := checkoutSettings(c)
	var req checkoutRequest
	if c.ShouldBindJSON(&req) != nil || req.Amount <= 0 || req.Amount != cfg.amount(req.Price) || req.Currency != cfg.currency {
		return nil, errUnavailable
	}
	s, err := req.validate(c, d.ShareClient(), hashid.FromContext(c), u, d.HashIDEncoder())
	if err != nil {
		return nil, err
	}
	ticket, _ := c.Value(inventory.GuestReceipt{}).(string)
	if u.ID == 0 && ticket == "" {
		value := rand.Text()
		ticket = ticketDigest(value)
		c.SetSameSite(http.SameSiteLaxMode)
		c.SetCookie(ticketCookie, value, 365*86400, "/", "", true, true)
	}

	db := d.DBClient()
	ctx, cancel := context.WithTimeout(c.Request.Context(), 15*time.Second)
	defer cancel()
	client := stripe.NewClient(cfg.key)
	current, err := checkoutRecord(c, db, s.ID, u.ID, ticket)
	if err != nil {
		return nil, errCheckout
	}
	if current != nil {
		if current.Paid {
			return gin.H{"paid": true}, nil
		}
		old, err := client.V1CheckoutSessions.Retrieve(ctx, current.SessionID, nil)
		if err != nil {
			return nil, errCheckout
		}
		if old.Status == stripe.CheckoutSessionStatusComplete {
			if err = settle(ctx, db, old); err != nil {
				return nil, errCheckout
			}
			return gin.H{"paid": true}, nil
		}
		if old.Status == stripe.CheckoutSessionStatusOpen && (req.Cancel || current.Amount != req.Amount || current.Currency != cfg.currency || current.Cost != req.Price) {
			old, err = client.V1CheckoutSessions.Expire(ctx, current.SessionID, nil)
			if err != nil {
				return nil, errCheckout
			}
		}
		if old.Status == stripe.CheckoutSessionStatusOpen && current.Amount == req.Amount && current.Currency == cfg.currency && current.Cost == req.Price {
			return gin.H{"url": old.URL}, nil
		}
		if old.Status != stripe.CheckoutSessionStatusExpired {
			return nil, errUnavailable
		}
		if err = expire(ctx, db, current.SessionID); err != nil {
			return nil, errCheckout
		}
	}
	if req.Cancel {
		return gin.H{"cancelled": true}, nil
	}
	// Throttle new sessions without blocking a customer who resumes an existing one.
	throttle := fmt.Sprintf("checkout:%s:%d", c.ClientIP(), s.ID)
	if _, limited := d.KV().Get(throttle); limited {
		return nil, errCheckout
	}
	if err := d.KV().Set(throttle, true, 3); err != nil {
		return nil, errCheckout
	}
	back := d.SettingProvider().SiteURL(c).JoinPath("s", hashid.EncodeShareID(d.HashIDEncoder(), s.ID)).String()
	params := &stripe.CheckoutSessionCreateParams{
		Mode:               stripe.String("payment"),
		PaymentMethodTypes: stripe.StringSlice([]string{"card"}),
		SuccessURL:         stripe.String(back + "?checkout=return"),
		CancelURL:          stripe.String(back + "?checkout=cancel"),
		LineItems: []*stripe.CheckoutSessionCreateLineItemParams{{
			Quantity: stripe.Int64(1),
			PriceData: &stripe.CheckoutSessionCreateLineItemPriceDataParams{
				Currency: stripe.String(cfg.currency), UnitAmount: stripe.Int64(req.Amount),
				ProductData: &stripe.CheckoutSessionCreateLineItemPriceDataProductDataParams{Name: stripe.String("Cloudreve Delighted share access")},
			},
		}},
	}
	params.SetIdempotencyKey(rand.Text())
	session, err := client.V1CheckoutSessions.Create(ctx, params)
	if err != nil || session.ID == "" || session.URL == "" {
		return nil, errCheckout
	}
	// Snapshot the share of the sale when the buyer accepts the quote.
	order := db.Purchase.Create().SetLink(s.ID).SetCost(req.Price).SetPaid(false).SetSeller(s.Edges.User.ID).
		SetSellerPercent(d.SettingProvider().ShareSellerPercent(c)).
		SetSessionID(session.ID).SetCurrency(cfg.currency).SetAmount(req.Amount)
	if u.ID > 0 {
		order.SetBuyer(u.ID)
	} else {
		order.SetTicketHash(ticket)
	}
	if err = order.Exec(c); err != nil {
		// A concurrent points purchase or checkout owns the unique buyer/link pair.
		_, _ = client.V1CheckoutSessions.Expire(ctx, session.ID, nil)
		return nil, errCheckout
	}
	return gin.H{"url": session.URL}, nil
}

// settle is shared by the signed webhook and the server-side status refresh.
// Only the transaction that changes paid from false to true awards the seller.
func settle(ctx context.Context, db *ent.Client, session *stripe.CheckoutSession) error {
	if session == nil || session.ID == "" || session.Mode != stripe.CheckoutSessionModePayment ||
		session.Status != stripe.CheckoutSessionStatusComplete || session.PaymentStatus != stripe.CheckoutSessionPaymentStatusPaid {
		return errors.New("unconfirmed payment")
	}
	tx, err := db.Tx(ctx)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	row, err := tx.Purchase.Query().Where(purchase.SessionID(session.ID)).Only(ctx)
	if err != nil {
		return err
	}
	if row.Amount != session.AmountTotal || row.Currency != string(session.Currency) || row.Seller <= 0 || row.Cost <= 0 {
		return errors.New("checkout amount or currency mismatch")
	}
	if row.Paid {
		return nil
	}
	n, err := tx.Purchase.Update().Where(purchase.ID(row.ID), purchase.Paid(false)).SetPaid(true).Save(ctx)
	if err != nil || n == 0 {
		return err
	}
	if err = awardSeller(ctx, tx.Client(), row.Seller, row.Cost, row.SellerPercent); err != nil {
		return err
	}
	if err = tx.Commit(); err != nil {
		return err
	}
	if row.Buyer > 0 {
		inventory.NotifyAfterCommit(ctx, inventory.Change{Kind: inventory.ChangeReceived, OwnerID: row.Buyer})
	}
	return nil
}

func expire(ctx context.Context, db *ent.Client, id string) error {
	if id == "" {
		return errUnavailable
	}
	_, err := db.Purchase.Delete().Where(purchase.SessionID(id), purchase.Paid(false)).Exec(ctx)
	return err
}

func verifyEvent(data []byte, signature, secret string) (*stripe.Event, error) {
	if secret == "" || webhook.ValidatePayload(data, signature, secret) != nil {
		return nil, errors.New("invalid signature")
	}
	var event stripe.Event
	if err := json.Unmarshal(data, &event); err != nil || event.Data == nil {
		return nil, errors.New("invalid event")
	}
	return &event, nil
}

func handleEvent(ctx context.Context, db *ent.Client, event *stripe.Event) error {
	switch event.Type {
	case stripe.EventTypeCheckoutSessionCompleted, stripe.EventTypeCheckoutSessionExpired, stripe.EventTypeCheckoutSessionAsyncPaymentSucceeded:
	default:
		return nil
	}
	var session stripe.CheckoutSession
	if err := json.Unmarshal(event.Data.Raw, &session); err != nil {
		return err
	}
	if event.Type == stripe.EventTypeCheckoutSessionExpired {
		return expire(ctx, db, session.ID)
	}
	if session.PaymentStatus != stripe.CheckoutSessionPaymentStatusPaid {
		return nil
	}
	err := settle(ctx, db, &session)
	if ent.IsNotFound(err) {
		// Ignore unrelated Checkout Sessions from the same Stripe account.
		exists, e := db.Purchase.Query().Where(purchase.SessionID(session.ID)).Exist(ctx)
		if e == nil && !exists {
			return nil
		}
	}
	return err
}

func StripeWebhook(c *gin.Context, data []byte) int {
	cfg := checkoutSettings(c)
	event, err := verifyEvent(data, c.GetHeader("Stripe-Signature"), cfg.secret)
	live := strings.HasPrefix(cfg.key, "sk_live_") || strings.HasPrefix(cfg.key, "rk_live_")
	if err != nil || event.Livemode != live {
		return http.StatusBadRequest
	}
	if err = handleEvent(c, dependency.FromContext(c).DBClient(), event); err != nil {
		return http.StatusInternalServerError
	}
	return http.StatusOK
}
