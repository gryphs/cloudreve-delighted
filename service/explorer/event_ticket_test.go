package explorer

import (
	"net/http"
	"net/http/httptest"
	"net/url"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/cloudreve/Cloudreve/v4/pkg/auth"
	"github.com/cloudreve/Cloudreve/v4/pkg/cache"
	"github.com/stretchr/testify/require"
)

func TestEventTicketIsSingleUseAndExpires(t *testing.T) {
	const nonce = "test-a-unique-ticket-nonce"
	kv := cache.NewMemoStore("", nil)
	req := httptest.NewRequest(http.MethodGet, "http://drive.test/api/v4/file/events/ws", nil)
	req.Header.Set("Sec-WebSocket-Protocol", eventProtocol+", "+ticketPrefix+nonce)
	future, past := time.Now().Add(time.Hour), time.Now().Add(-time.Minute)
	state := eventTicket{UserID: 1, Session: auth.AccessSession{ID: "session", Expires: future}, Deadline: future}
	require.NoError(t, kv.Set(ticketKey(nonce), state, 30))
	var successes atomic.Int32
	var wg sync.WaitGroup
	for range 32 {
		wg.Go(func() {
			if _, ok := takeEventTicket(req, kv); ok {
				successes.Add(1)
			}
		})
	}
	wg.Wait()
	require.EqualValues(t, 1, successes.Load())
	for _, invalid := range []eventTicket{
		{UserID: 1, Session: state.Session, Deadline: past},
		{UserID: 1, Session: auth.AccessSession{ID: "old", Expires: past}, Deadline: future},
		{UserID: 1, Session: auth.AccessSession{Expires: future}, Deadline: future},
		{UserID: 0, Session: state.Session, Deadline: future},
	} {
		require.NoError(t, kv.Set(ticketKey(nonce), invalid, 30))
		_, ok := takeEventTicket(req, kv)
		require.False(t, ok)
	}
}

func TestEventOrigin(t *testing.T) {
	r := httptest.NewRequest(http.MethodGet, "https://drive.test:8443/api/v4/file/events/ws", nil)
	sites := []*url.URL{{Scheme: "https", Host: "public.test"}}
	r.Header.Set("X-Forwarded-Host", "other.test")
	require.False(t, allowedEventOrigin(r, sites))
	for _, bad := range []string{"null", "https://other.test", "https://drive.test", "http://drive.test:8443",
		"https://public.test:8443", "https://public.test/path", "https://public.test?x", "https://user@public.test"} {
		r.Header.Set("Origin", bad)
		require.False(t, allowedEventOrigin(r, sites), bad)
	}
	for _, good := range []string{"https://DRIVE.test:8443", "https://public.test"} {
		r.Header.Set("Origin", good)
		require.True(t, allowedEventOrigin(r, sites), good)
		r.Header.Add("Origin", good)
		require.False(t, allowedEventOrigin(r, sites))
	}
}

func TestEventOriginDefaultPorts(t *testing.T) {
	r := httptest.NewRequest(http.MethodGet, "http://drive.test:80/api/v4/file/events/ws", nil)
	sites := []*url.URL{{Scheme: "https", Host: "[2001:db8::1]:443"}}
	for _, origin := range []string{"http://drive.test", "https://[2001:db8::1]"} {
		r.Header.Set("Origin", origin)
		require.True(t, allowedEventOrigin(r, sites), origin)
	}
	for _, origin := range []string{"https://drive.test", "http://drive.test:443", "https://[2001:db8::1]:80"} {
		r.Header.Set("Origin", origin)
		require.False(t, allowedEventOrigin(r, sites), origin)
	}
}
