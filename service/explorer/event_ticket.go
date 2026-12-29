package explorer

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/gob"
	"fmt"
	"net/http"
	"net/url"
	"strings"
	"time"

	"github.com/cloudreve/Cloudreve/v4/application/dependency"
	"github.com/cloudreve/Cloudreve/v4/inventory"
	"github.com/cloudreve/Cloudreve/v4/pkg/auth"
	"github.com/cloudreve/Cloudreve/v4/pkg/cache"
	"github.com/cloudreve/Cloudreve/v4/pkg/serializer"
	"github.com/gorilla/websocket"
)

const (
	eventProtocol = "cloudreve.file-events.v1"
	ticketPrefix  = "ticket."
	ticketTTL     = 30 * time.Second
)

type EventTicketResponse struct {
	Ticket  string `json:"ticket,omitempty"`
	Refresh bool   `json:"refresh,omitempty"`
}

type eventTicket struct {
	UserID   int
	Session  auth.AccessSession
	Deadline time.Time
}

func init() {
	gob.Register(eventTicket{})
}

func ticketKey(ticket string) string {
	return fmt.Sprintf("file_event_ticket_%x", sha256.Sum256([]byte(ticket)))
}

func (t eventTicket) valid(kv cache.Driver) bool {
	if t.UserID <= 0 || t.Session.ID == "" || !time.Now().Before(t.Session.Expires) {
		return false
	}
	_, revoked := kv.Get(auth.RevokeTokenPrefix + t.Session.ID)
	return !revoked
}

// IssueEventTicket uses the normal JWT middleware. Browsers cannot set an
// Authorization header on an upgrade, so pass a short-lived nonce as a
// second offered subprotocol. Only the protocol name is echoed.
func IssueEventTicket(ctx context.Context) (*EventTicketResponse, error) {
	if err := auth.CheckFirstParty(ctx); err != nil {
		return nil, err
	}
	u := inventory.UserFromContext(ctx)
	if u == nil || u.ID <= 0 || u.ID != inventory.UserIDFromContext(ctx) {
		return nil, serializer.NewError(serializer.CodeNoPermissionErr, "Login required", nil)
	}
	session, ok := auth.AccessSessionFromContext(ctx)
	if !ok {
		// Access tokens issued before session binding still work over HTTP.
		// The web client can renew once using its existing refresh token.
		return &EventTicketResponse{Refresh: true}, nil
	}
	kv := dependency.FromContext(ctx).KV()
	state := eventTicket{UserID: u.ID, Session: session, Deadline: time.Now().Add(ticketTTL)}
	if !state.valid(kv) {
		return nil, serializer.NewError(serializer.CodeCredentialInvalid, "Session expired", nil)
	}
	nonce := rand.Text()
	if err := kv.Set(ticketKey(nonce), state, int(ticketTTL.Seconds())); err != nil {
		return nil, serializer.NewError(serializer.CodeInternalSetting, "Failed to issue event ticket", err)
	}
	return &EventTicketResponse{Ticket: nonce}, nil
}

func takeEventTicket(r *http.Request, kv cache.Driver) (eventTicket, bool) {
	protocols := websocket.Subprotocols(r)
	if len(protocols) != 2 || protocols[0] != eventProtocol || !strings.HasPrefix(protocols[1], ticketPrefix) {
		return eventTicket{}, false
	}
	nonce := strings.TrimPrefix(protocols[1], ticketPrefix)
	if len(nonce) < 20 || len(nonce) > 128 {
		return eventTicket{}, false
	}
	value, ok := kv.Take(ticketKey(nonce))
	ticket, typed := value.(eventTicket)
	return ticket, ok && typed && time.Now().Before(ticket.Deadline) && ticket.valid(kv)
}

func allowedEventOrigin(r *http.Request, sites []*url.URL) bool {
	if len(r.Header.Values("Origin")) != 1 {
		return false
	}
	origin, err := url.Parse(r.Header.Get("Origin"))
	if err != nil || origin.Hostname() == "" || (origin.Scheme != "http" && origin.Scheme != "https") ||
		origin.User != nil || origin.Path != "" || origin.RawQuery != "" || origin.ForceQuery || origin.Fragment != "" {
		return false
	}
	scheme := "http"
	if r.TLS != nil {
		scheme = "https"
	}
	// Browsers omit default ports from Origin, including when a configured
	// public site or the proxy's Host explicitly includes :443 or :80.
	same := func(site *url.URL) bool {
		return site != nil && origin.Scheme == site.Scheme &&
			strings.EqualFold(origin.Hostname(), site.Hostname()) && eventPort(origin) == eventPort(site)
	}
	if same(&url.URL{Scheme: scheme, Host: r.Host}) {
		return true
	}
	// TLS may terminate at a reverse proxy. Trust only explicit site URLs,
	// never an arbitrary forwarded host or a wildcard CORS setting.
	for _, site := range sites {
		if same(site) {
			return true
		}
	}
	return false
}

func eventPort(u *url.URL) string {
	if port := u.Port(); port != "" {
		return port
	}
	if u.Scheme == "https" {
		return "443"
	}
	return "80"
}
