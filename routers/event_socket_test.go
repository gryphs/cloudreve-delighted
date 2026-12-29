package routers

import (
	"bufio"
	"bytes"
	"context"
	"database/sql"
	"encoding/json"
	"net"
	"net/http"
	"net/http/httptest"
	"net/url"
	"path/filepath"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"entgo.io/ent/dialect"
	entsql "entgo.io/ent/dialect/sql"
	"github.com/cloudreve/Cloudreve/v4/application/dependency"
	"github.com/cloudreve/Cloudreve/v4/ent"
	"github.com/cloudreve/Cloudreve/v4/inventory"
	"github.com/cloudreve/Cloudreve/v4/inventory/types"
	"github.com/cloudreve/Cloudreve/v4/middleware"
	"github.com/cloudreve/Cloudreve/v4/pkg/auth"
	"github.com/cloudreve/Cloudreve/v4/pkg/boolset"
	"github.com/cloudreve/Cloudreve/v4/pkg/cache"
	"github.com/cloudreve/Cloudreve/v4/pkg/conf"
	"github.com/cloudreve/Cloudreve/v4/pkg/filemanager/eventhub"
	"github.com/cloudreve/Cloudreve/v4/pkg/filemanager/fs"
	"github.com/cloudreve/Cloudreve/v4/pkg/hashid"
	"github.com/cloudreve/Cloudreve/v4/pkg/logging"
	"github.com/cloudreve/Cloudreve/v4/pkg/setting"
	"github.com/cloudreve/Cloudreve/v4/service/explorer"
	"github.com/gin-gonic/gin"
	"github.com/golang-jwt/jwt/v5"
	"github.com/gorilla/websocket"
	"github.com/stretchr/testify/require"
)

type liveSettings struct {
	receivedShareSettings
	disabled atomic.Bool
}

func (s *liveSettings) EventHubEnabled(context.Context) bool       { return !s.disabled.Load() }
func (s *liveSettings) AllSiteURLs(ctx context.Context) []*url.URL { return []*url.URL{s.SiteURL(ctx)} }
func (s *liveSettings) DBFS(context.Context) *setting.DBFS         { return &setting.DBFS{} }
func (s *liveSettings) AuditEnabled(context.Context) bool          { return false }
func (s *liveSettings) TokenAuth(context.Context) *setting.TokenAuth {
	return &setting.TokenAuth{AccessTokenTTL: time.Hour, RefreshTokenTTL: 24 * time.Hour}
}

type liveDep struct {
	receivedShareDep
	settings liveSettings
	hub      eventhub.EventHub
	kv       cache.Driver
}

func (d *liveDep) SettingProvider() setting.Provider { return &d.settings }
func (d *liveDep) EventHub() eventhub.EventHub       { return d.hub }
func (d *liveDep) KV() cache.Driver                  { return d.kv }
func (d *liveDep) FileClient() inventory.FileClient {
	return inventory.NewFileClient(d.db, conf.SQLiteDB, d.encoder)
}
func (d *liveDep) ForkWithLogger(ctx context.Context, _ logging.Logger) context.Context {
	return context.WithValue(inventory.WithChangeSink(ctx, d.hub.Live()), dependency.DepCtx{}, d)
}

// Exercise a real HTTP upgrade, masking, frames and close handshake without
// depending on a machine's available TCP ports.
type pipeResponse struct {
	*httptest.ResponseRecorder
	server   net.Conn
	buf      *bufio.ReadWriter
	hijacked bool
}

func (w *pipeResponse) Hijack() (net.Conn, *bufio.ReadWriter, error) {
	w.hijacked = true
	return w.server, w.buf, nil
}

func TestBrowserFileEvents(t *testing.T) {
	oldMode, oldStore := gin.Mode(), middleware.Store
	gin.SetMode(gin.TestMode)
	t.Cleanup(func() { gin.SetMode(oldMode); middleware.Store = oldStore })
	ctx := t.Context()
	raw, err := sql.Open("sqlite3", filepath.Join(t.TempDir(), "events.db")+"?_fk=1")
	require.NoError(t, err)
	raw.SetMaxOpenConns(1) // Match the master's SQLite pool during concurrent revalidation.
	db := ent.NewClient(ent.Driver(entsql.OpenDB(dialect.SQLite, raw)))
	t.Cleanup(func() { require.NoError(t, db.Close()) })
	require.NoError(t, db.Schema.Create(ctx))
	h, err := hashid.New("browser-events")
	require.NoError(t, err)
	d := &liveDep{receivedShareDep: receivedShareDep{db: db, directLinkScopeDep: directLinkScopeDep{encoder: h}}}
	d.kv = cache.NewMemoStore("", d.Logger())
	d.hub = eventhub.NewEventHub(d.UserClient(), inventory.NewFsEventClient(db, conf.SQLiteDB), &d.settings)
	t.Cleanup(d.hub.Close)
	secret := []byte("browser-session-test")
	d.verifier = auth.NewTokenAuth(h, &d.settings, secret, d.UserClient(), d.Logger(), d.kv, nil)
	permissions := &boolset.BooleanSet{}
	boolset.Set(types.GroupPermissionShareDownload, true, permissions)
	for _, name := range []string{"owner", "user", "guest"} {
		db.Group.Create().SetName(name).SetPermissions(permissions).SetSettings(&types.GroupSetting{}).SaveX(ctx)
	}
	owner := db.User.Create().SetEmail("a@example.org").SetNick("A").SetGroupID(1).SetSettings(&types.UserSetting{}).SaveX(ctx)
	other := db.User.Create().SetEmail("b@example.org").SetNick("B").SetGroupID(2).SetSettings(&types.UserSetting{}).SaveX(ctx)
	root := db.File.Create().SetOwner(owner).SetName("").SetType(int(types.FileTypeFolder)).SaveX(ctx)
	doc := db.File.Create().SetOwner(owner).SetParent(root).SetName("doc.txt").SetType(int(types.FileTypeFile)).SaveX(ctx)
	link, err := d.ShareClient().Upsert(ctx, &inventory.CreateShareParams{OwnerID: owner.ID, FileID: doc.ID, Password: "password", Props: &types.ShareProps{Access: types.AccessRules{hashid.EncodeUserID(h, other.ID): inventory.View}}})
	require.NoError(t, err)
	router := initMasterRouter(d)
	token := func(uid int, session, client string) string {
		raw, err := jwt.NewWithClaims(jwt.SigningMethodHS256, auth.Claims{
			TokenType: auth.TokenTypeAccess, SessionID: session, ClientID: client, Scopes: []string{types.ScopeFilesRead},
			RegisteredClaims: jwt.RegisteredClaims{Subject: hashid.EncodeUserID(h, uid), ExpiresAt: jwt.NewNumericDate(time.Now().Add(time.Hour))},
		}).SignedString(secret)
		require.NoError(t, err)
		return auth.TokenHeaderPrefix + raw
	}
	ticket := func(header string, want bool) explorer.EventTicketResponse {
		r := httptest.NewRequest(http.MethodPost, "/api/v4/file/events/ticket", nil)
		r.Header.Set("Authorization", header)
		w := httptest.NewRecorder()
		router.ServeHTTP(w, r)
		var resp struct {
			Code int                          `json:"code"`
			Data explorer.EventTicketResponse `json:"data"`
		}
		require.NoError(t, json.Unmarshal(w.Body.Bytes(), &resp))
		require.Equal(t, want, resp.Code == 0, w.Body.String())
		if want {
			require.Equal(t, "no-store", w.Header().Get("Cache-Control"))
		}
		return resp.Data
	}
	ticket("", false)
	ticket(token(owner.ID, "a", "oauth"), false)
	require.True(t, ticket(token(owner.ID, "", ""), true).Refresh)
	const protocol = "cloudreve.file-events.v1"
	const origin = "https://drive.example.org"
	var servers sync.WaitGroup
	t.Cleanup(servers.Wait)
	dial := func(nonce, from string, status int) *websocket.Conn {
		t.Helper()
		dialer := websocket.Dialer{Subprotocols: []string{protocol, "ticket." + nonce}, HandshakeTimeout: 3 * time.Second}
		dialer.NetDialContext = func(context.Context, string, string) (net.Conn, error) {
			client, server := net.Pipe()
			servers.Go(func() {
				defer server.Close()
				buf := bufio.NewReadWriter(bufio.NewReader(server), bufio.NewWriter(server))
				r, err := http.ReadRequest(buf.Reader)
				if err != nil {
					return
				}
				w := &pipeResponse{ResponseRecorder: httptest.NewRecorder(), server: server, buf: buf}
				router.ServeHTTP(w, r)
				if !w.hijacked {
					_ = w.Result().Write(server)
				}
			})
			return client, nil
		}
		conn, resp, err := dialer.DialContext(ctx, "ws://internal/api/v4/file/events/ws", http.Header{"Origin": []string{from}})
		require.NotNil(t, resp, "%v", err)
		require.Equal(t, status, resp.StatusCode)
		if status != 101 {
			require.Error(t, err)
			return nil
		}
		require.NoError(t, err)
		t.Cleanup(func() { _ = conn.Close() })
		require.Equal(t, protocol, conn.Subprotocol())
		require.NoError(t, conn.SetReadDeadline(time.Now().Add(5*time.Second)))
		return conn
	}
	read := func(c *websocket.Conn, want string) {
		t.Helper()
		_, data, err := c.ReadMessage()
		require.NoError(t, err)
		require.JSONEq(t, want, string(data))
	}
	login, err := d.TokenAuth().Issue(ctx, &auth.IssueTokenArgs{User: owner})
	require.NoError(t, err)
	refreshed, err := d.TokenAuth().Refresh(ctx, login.RefreshToken)
	require.NoError(t, err)
	first := ticket(auth.TokenHeaderPrefix+login.AccessToken, true).Ticket
	for _, bad := range []string{"null", "http://drive.example.org", "https://drive.example.org.evil", "https://drive.example.org:1234", "https://a@drive.example.org"} {
		dial(first, bad, http.StatusForbidden)
	}
	a := dial(first, origin, 101)
	read(a, `{"type":"ready"}`)
	dial(first, origin, http.StatusUnauthorized)
	b := dial(ticket(token(owner.ID, "b", ""), true).Ticket, "http://internal", 101)
	read(b, `{"type":"ready"}`)
	c := dial(ticket(token(other.ID, "c", ""), true).Ticket, origin, 101)
	read(c, `{"type":"ready"}`)
	subscribe := func(password string) {
		uri := fs.NewShareUri(hashid.EncodeShareID(h, link.ID), password)
		require.NoError(t, c.WriteJSON(gin.H{"type": "subscribe", "watch": 3, "uri": uri}))
	}
	subscribe("bad")
	read(c, `{"type":"revoked","watch":3}`)
	subscribe("password")
	read(c, `{"type":"subscribed","watch":3}`)
	ctx = inventory.WithChangeSink(ctx, d.hub.Live())
	// A share's virtual parent is outside the authorized file set. Its
	// metadata can cause a validity check but no message on the wire.
	inventory.NotifyAfterCommit(ctx, inventory.Change{Kind: inventory.ChangeFiles, OwnerID: owner.ID, Path: []inventory.ChangeNode{{ID: root.ID}}})
	for _, device := range []*websocket.Conn{a, b} {
		read(device, `{"type":"changed","changes":[{"kind":"files"}]}`)
	}
	// The after-commit lookup must use a live (non-transactional) client.
	fc, tx, txCtx, err := inventory.WithTx(ctx, d.FileClient())
	require.NoError(t, err)
	_, err = fc.Rename(txCtx, doc, "renamed.txt")
	require.NoError(t, err)
	inventory.NotifyShareSources(txCtx, fc, doc.ID)
	require.NoError(t, inventory.Commit(tx))
	read(c, `{"type":"changed","changes":[{"kind":"received"}]}`)
	fc, tx, txCtx, err = inventory.WithTx(ctx, d.FileClient())
	require.NoError(t, err)
	inventory.NotifyShareSources(txCtx, fc, doc.ID)
	require.NoError(t, inventory.Rollback(tx))
	err = inventory.NewWorkspace(db, owner.ID, h).Update(ctx, []int{doc.ID}, inventory.WorkspaceStarred, true)
	require.NoError(t, err)
	for _, device := range []*websocket.Conn{a, b} {
		read(device, `{"type":"changed","changes":[{"kind":"starred"}]}`)
	}
	for range 200 {
		inventory.NotifyAfterCommit(ctx, inventory.Change{Kind: inventory.ChangeFiles, OwnerID: owner.ID, Path: []inventory.ChangeNode{{ID: doc.ID}, {ID: root.ID}}})
	}
	for _, device := range []*websocket.Conn{a, b} {
		read(device, `{"type":"changed","changes":[{"kind":"files"}]}`)
	}
	read(c, `{"type":"changed","changes":[{"kind":"files","watch":3}]}`)
	require.NoError(t, d.ShareClient().Delete(ctx, link.ID))
	read(c, `{"type":"revoked","watch":3}`)
	read(c, `{"type":"changed","changes":[{"kind":"received"}]}`)
	read(a, `{"type":"changed","changes":[{"kind":"shares"}]}`)
	read(b, `{"type":"changed","changes":[{"kind":"shares"}]}`)
	nonce := ticket(auth.TokenHeaderPrefix+refreshed.AccessToken, true).Ticket
	body, err := json.Marshal(gin.H{"refresh_token": refreshed.RefreshToken})
	require.NoError(t, err)
	logout := httptest.NewRequest(http.MethodDelete, "/api/v4/session/token", bytes.NewReader(body))
	logout.Header.Set("Content-Type", "application/json")
	response := httptest.NewRecorder()
	router.ServeHTTP(response, logout)
	require.Contains(t, response.Body.String(), `"code":0`)
	dial(nonce, origin, http.StatusUnauthorized)
	ticket(auth.TokenHeaderPrefix+login.AccessToken, false)
	_, _, err = a.ReadMessage()
	require.True(t, websocket.IsCloseError(err, websocket.CloseGoingAway), "%v", err)
	d.settings.disabled.Store(true)
	ticket(token(owner.ID, "b", ""), false)
	inventory.NotifyAfterCommit(ctx, inventory.Change{Kind: inventory.ChangeFiles, OwnerID: owner.ID})
	_, _, err = b.ReadMessage()
	require.True(t, websocket.IsCloseError(err, 4003), "%v", err)
}
