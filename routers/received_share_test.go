package routers

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"net/url"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/cloudreve/Cloudreve/v4/application/dependency"
	"github.com/cloudreve/Cloudreve/v4/ent"
	"github.com/cloudreve/Cloudreve/v4/inventory"
	"github.com/cloudreve/Cloudreve/v4/inventory/types"
	"github.com/cloudreve/Cloudreve/v4/middleware"
	"github.com/cloudreve/Cloudreve/v4/pkg/auth"
	"github.com/cloudreve/Cloudreve/v4/pkg/boolset"
	"github.com/cloudreve/Cloudreve/v4/pkg/conf"
	"github.com/cloudreve/Cloudreve/v4/pkg/hashid"
	"github.com/cloudreve/Cloudreve/v4/pkg/logging"
	"github.com/cloudreve/Cloudreve/v4/pkg/serializer"
	"github.com/cloudreve/Cloudreve/v4/pkg/setting"
	"github.com/gin-gonic/gin"
	"github.com/golang-jwt/jwt/v5"
	"github.com/stretchr/testify/require"
)

type receivedShareSettings struct{ setting.Provider }

func (receivedShareSettings) ExposeUserEmail(context.Context) bool { return true }
func (receivedShareSettings) SiteURL(context.Context) *url.URL {
	return &url.URL{Scheme: "https", Host: "drive.example.org"}
}
func (receivedShareSettings) SiteBasic(context.Context) *setting.SiteBasic {
	return &setting.SiteBasic{Name: "Test Drive"}
}
func (receivedShareSettings) PWA(context.Context) *setting.PWASetting { return &setting.PWASetting{} }

type receivedShareDep struct {
	directLinkScopeDep
	db       *ent.Client
	verifier auth.TokenAuth
}

func (d *receivedShareDep) ForkWithLogger(ctx context.Context, _ logging.Logger) context.Context {
	return context.WithValue(ctx, dependency.DepCtx{}, d)
}
func (d *receivedShareDep) DBClient() *ent.Client            { return d.db }
func (d *receivedShareDep) UserClient() inventory.UserClient { return inventory.NewUserClient(d.db) }
func (d *receivedShareDep) ShareClient() inventory.ShareClient {
	return inventory.NewShareClient(d.db, conf.SQLiteDB, d.encoder)
}
func (d *receivedShareDep) TokenAuth() auth.TokenAuth         { return d.verifier }
func (d *receivedShareDep) SettingProvider() setting.Provider { return receivedShareSettings{} }

func TestReceivedShareRoute(t *testing.T) {
	previousMode, previousStore := gin.Mode(), middleware.Store
	gin.SetMode(gin.TestMode)
	t.Cleanup(func() { gin.SetMode(previousMode); middleware.Store = previousStore })
	ctx := t.Context()
	db, err := ent.Open("sqlite3", filepath.Join(t.TempDir(), "received.db")+"?_fk=1")
	require.NoError(t, err)
	t.Cleanup(func() { require.NoError(t, db.Close()) })
	require.NoError(t, db.Schema.Create(ctx))
	h, err := hashid.New("received-route")
	require.NoError(t, err)
	secret := []byte("received-route-fixture-key")
	d := &receivedShareDep{directLinkScopeDep: directLinkScopeDep{encoder: h}, db: db}
	d.verifier = auth.NewTokenAuth(h, nil, secret, nil, d.Logger(), nil, nil)
	permissions := &boolset.BooleanSet{}
	boolset.Set(types.GroupPermissionShareDownload, true, permissions)
	for _, name := range []string{"owner", "user", "guest"} {
		db.Group.Create().SetName(name).SetPermissions(permissions).SetSettings(&types.GroupSetting{FreeShares: true}).SaveX(ctx)
	}
	owner := db.User.Create().SetGroupID(1).SetNick("Alice").SetEmail("alice@example.org").SetSettings(&types.UserSetting{}).SaveX(ctx)
	u := db.User.Create().SetGroupID(2).SetNick("Bob").SetEmail("bob@example.org").SetSettings(&types.UserSetting{}).SaveX(ctx)
	other := db.User.Create().SetGroupID(2).SetNick("Dan").SetEmail("dan@example.org").SetSettings(&types.UserSetting{}).SaveX(ctx)
	root := db.File.Create().SetOwner(owner).SetName("").SetType(int(types.FileTypeFolder)).SaveX(ctx)
	send := func(name, password string, rules types.AccessRules) string {
		source := db.File.Create().SetName(name).SetParent(root).SetOwner(owner).SetType(int(types.FileTypeFile)).SaveX(ctx)
		link, err := d.ShareClient().Upsert(ctx, &inventory.CreateShareParams{OwnerID: owner.ID, FileID: source.ID, Password: password,
			Props: &types.ShareProps{Access: rules, Note: "sender-private", Price: 42}})
		require.NoError(t, err)
		return hashid.EncodeShareID(h, link.ID)
	}
	visible := send("budget.xls", "", types.AccessRules{"group:" + hashid.EncodeGroupID(h, u.GroupUsers): 15})
	locked := send("confidential.doc", "passcode", types.AccessRules{
		hashid.EncodeUserID(h, u.ID): inventory.View, hashid.EncodeUserID(h, other.ID): inventory.View, "guest": inventory.View,
	})
	router := initMasterRouter(d)
	token := func(uid int, client string) string {
		signed, err := jwt.NewWithClaims(jwt.SigningMethodHS256, auth.Claims{
			TokenType: auth.TokenTypeAccess, ClientID: client, Scopes: []string{types.ScopeSharesRead},
			RegisteredClaims: jwt.RegisteredClaims{Subject: hashid.EncodeUserID(h, uid), ExpiresAt: jwt.NewNumericDate(time.Now().Add(time.Hour))},
		}).SignedString(secret)
		require.NoError(t, err)
		return auth.TokenHeaderPrefix + signed
	}
	call := func(header, path string, code int) map[string]any {
		t.Helper()
		req := httptest.NewRequest(http.MethodGet, "/api/v4/share/"+path, nil)
		req.Header.Set(auth.AuthorizationHeader, header)
		rec := httptest.NewRecorder()
		router.ServeHTTP(rec, req)
		require.Equal(t, 200, rec.Code)
		var response struct {
			Code int
			Data map[string]any
		}
		require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &response))
		require.Equal(t, code, response.Code, rec.Body.String())
		if code == 0 && strings.HasPrefix(path, "received") {
			require.Equal(t, "private, no-store", rec.Header().Get("Cache-Control"))
			for _, value := range []string{"passcode", "sender-private", "confidential.doc", "alice@example.org", "source_uri", "checkout", "balance", "purchased", "password\"", "access\""} {
				require.NotContains(t, rec.Body.String(), value)
			}
		}
		return response.Data
	}
	bob := token(u.ID, "")
	call("", "received", serializer.CodeCheckLogin)
	call(token(u.ID, "third-party"), "received", serializer.CodeNoPermissionErr)
	for _, query := range []string{"page_size=101", "page_size=0", "next_page_token=bad", "q=%00", "q=" + strings.Repeat("x", 256)} {
		call(bob, "received?"+query, serializer.CodeParamErr)
	}
	result := call(bob, "received?page_size=1", 0)
	require.Len(t, result["shares"], 1)
	first := result["shares"].([]any)[0].(map[string]any)
	require.Equal(t, locked, first["id"])
	require.Equal(t, true, first["password_protected"])
	require.Equal(t, "user", first["via"])
	require.Equal(t, map[string]any{"id": hashid.EncodeUserID(h, owner.ID), "nickname": owner.Nick}, first["owner"])
	for _, field := range []string{"name", "source_type", "price", "url", "password", "access", "note"} {
		require.NotContains(t, first, field)
	}
	cursor := result["pagination"].(map[string]any)["next_token"].(string)
	next := "received?next_page_token=" + url.QueryEscape(cursor)
	call(token(other.ID, ""), next, serializer.CodeParamErr)
	result = call(bob, next, 0)
	require.Len(t, result["shares"], 1)
	second := result["shares"].([]any)[0].(map[string]any)
	require.Equal(t, visible, second["id"])
	require.Equal(t, "group", second["via"])
	require.EqualValues(t, inventory.View|inventory.Modify, second["access_mask"])
	require.EqualValues(t, 42, second["price"])
	require.EqualValues(t, 0, second["source_type"])
	require.Empty(t, call(bob, "received?q=CONFIDENTIAL", 0)["shares"])
	require.Empty(t, call(token(owner.ID, ""), "received", 0)["shares"])
	require.Len(t, call(bob, "received?q=BUDGET", 0)["shares"], 1)
	for _, suffix := range []string{"", "?password=wrong"} {
		info := call(bob, "info/"+locked+suffix, 0)
		require.Equal(t, false, info["unlocked"])
		require.NotContains(t, info, "name")
		require.NotContains(t, info, "source_type")
		require.NotContains(t, info, "price")
	}
	info := call(bob, "info/"+locked+"?password=passcode", 0)
	require.Equal(t, true, info["unlocked"])
	require.Equal(t, "confidential.doc", info["name"])
	require.EqualValues(t, 0, info["source_type"])
	req := httptest.NewRequest(http.MethodGet, "/s/"+locked, nil)
	req.Header.Set("User-Agent", "Twitterbot/1.0")
	rec := httptest.NewRecorder()
	router.ServeHTTP(rec, req)
	require.Equal(t, 200, rec.Code)
	require.Contains(t, rec.Body.String(), "Test Drive")
	require.NotContains(t, rec.Body.String(), "confidential.doc")
	require.Zero(t, db.Purchase.Query().CountX(ctx))
	for _, link := range db.Share.Query().AllX(ctx) {
		require.Zero(t, link.Views)
		require.Zero(t, link.Downloads)
	}
}
