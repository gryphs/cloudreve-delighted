package routers

import (
	"bytes"
	"context"
	"database/sql"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"entgo.io/ent/dialect"
	entsql "entgo.io/ent/dialect/sql"
	"github.com/cloudreve/Cloudreve/v4/application/dependency"
	"github.com/cloudreve/Cloudreve/v4/ent"
	"github.com/cloudreve/Cloudreve/v4/inventory"
	"github.com/cloudreve/Cloudreve/v4/inventory/debug"
	"github.com/cloudreve/Cloudreve/v4/inventory/types"
	"github.com/cloudreve/Cloudreve/v4/middleware"
	"github.com/cloudreve/Cloudreve/v4/pkg/auth"
	"github.com/cloudreve/Cloudreve/v4/pkg/boolset"
	"github.com/cloudreve/Cloudreve/v4/pkg/filemanager/fs"
	"github.com/cloudreve/Cloudreve/v4/pkg/hashid"
	"github.com/cloudreve/Cloudreve/v4/pkg/logging"
	"github.com/cloudreve/Cloudreve/v4/pkg/serializer"
	"github.com/cloudreve/Cloudreve/v4/pkg/setting"
	"github.com/cloudreve/Cloudreve/v4/service/explorer"
	"github.com/gin-gonic/gin"
	"github.com/golang-jwt/jwt/v5"
	"github.com/stretchr/testify/require"
)

type discussionSettings struct{ receivedShareSettings }

func (discussionSettings) AuditEnabled(context.Context) bool { return true }

type discussionDep struct{ receivedShareDep }

func (d *discussionDep) ForkWithLogger(ctx context.Context, _ logging.Logger) context.Context {
	return context.WithValue(ctx, dependency.DepCtx{}, d)
}
func (d *discussionDep) SettingProvider() setting.Provider { return discussionSettings{} }

func TestDiscussionRoutes(t *testing.T) {
	previousMode, previousStore := gin.Mode(), middleware.Store
	gin.SetMode(gin.TestMode)
	t.Cleanup(func() { gin.SetMode(previousMode); middleware.Store = previousStore })
	ctx := t.Context()
	raw, err := sql.Open("sqlite3", filepath.Join(t.TempDir(), "discussion.db")+"?_fk=1")
	require.NoError(t, err)
	raw.SetMaxOpenConns(1)
	var trace strings.Builder
	driver := debug.DebugWithContext(entsql.OpenDB(dialect.SQLite, raw), func(_ context.Context, args ...any) {
		fmt.Fprintln(&trace, args...)
	})
	db := ent.NewClient(ent.Driver(driver))
	t.Cleanup(func() { require.NoError(t, db.Close()) })
	require.NoError(t, db.Schema.Create(ctx))
	h, err := hashid.New("discussion-route")
	require.NoError(t, err)
	secret := []byte("discussion-fixture-key")
	d := &discussionDep{receivedShareDep{directLinkScopeDep: directLinkScopeDep{encoder: h}, db: db}}
	d.verifier = auth.NewTokenAuth(h, nil, secret, nil, d.Logger(), nil, nil)
	permissions := &boolset.BooleanSet{}
	boolset.Set(types.GroupPermissionShareDownload, true, permissions)
	for _, name := range []string{"owner", "user", "guest"} {
		db.Group.Create().SetName(name).SetPermissions(permissions).SetSettings(&types.GroupSetting{}).SaveX(ctx)
	}
	owner := db.User.Create().SetGroupID(1).SetNick("Alice").SetEmail("alice@example.org").SetSettings(&types.UserSetting{}).SaveX(ctx)
	actor := db.User.Create().SetGroupID(2).SetNick("Bob").SetEmail("bob@example.org").SetSettings(&types.UserSetting{}).SaveX(ctx)
	root := db.File.Create().SetOwner(owner).SetName("").SetType(int(types.FileTypeFolder)).SaveX(ctx)
	dir := db.File.Create().SetOwner(owner).SetParent(root).SetName("部门 %# +").SetType(int(types.FileTypeFolder)).SaveX(ctx)
	doc := db.File.Create().SetOwner(owner).SetParent(dir).SetName("report 100%?.txt").SetType(int(types.FileTypeFile)).SaveX(ctx)
	const password = "secret-passcode"
	const content = "private-message <b>& 你好</b>"
	id := hashid.EncodeFileID(h, doc.ID)
	actorID := hashid.EncodeUserID(h, actor.ID)
	share := func() *ent.Share {
		link, err := d.ShareClient().Upsert(ctx, &inventory.CreateShareParams{
			OwnerID: owner.ID, FileID: dir.ID, Password: password,
			Props: &types.ShareProps{Access: types.AccessRules{actorID: inventory.View | inventory.Comment}, Price: 27},
		})
		require.NoError(t, err)
		return link
	}
	a, b := share(), share()
	shareID := hashid.EncodeShareID(h, a.ID)
	path := func(base string, names ...string) string {
		u, err := fs.NewUriFromString(base)
		require.NoError(t, err)
		return u.Join(names...).String()
	}
	first := path(fs.NewShareUri(shareID, password), doc.Name)
	second := path(fs.NewShareUri(hashid.EncodeShareID(h, b.ID), password), doc.Name)
	wrong := path(fs.NewShareUri(shareID, "incorrect"), doc.Name)
	mine := path(fs.NewMyUri(hashid.EncodeUserID(h, owner.ID)), dir.Name, doc.Name)

	router := initMasterRouter(d)
	token := func(uid int, client, scope string) string {
		signed, err := jwt.NewWithClaims(jwt.SigningMethodHS256, auth.Claims{
			TokenType: auth.TokenTypeAccess, ClientID: client, Scopes: []string{scope},
			RegisteredClaims: jwt.RegisteredClaims{Subject: hashid.EncodeUserID(h, uid), ExpiresAt: jwt.NewNumericDate(time.Now().Add(time.Hour))},
		}).SignedString(secret)
		require.NoError(t, err)
		return auth.TokenHeaderPrefix + signed
	}
	alice, bob := token(owner.ID, "", types.ScopeFilesWrite), token(actor.ID, "", types.ScopeFilesWrite)
	noFiles, thirdParty := token(actor.ID, "oauth-client", types.ScopeSharesRead), token(actor.ID, "oauth-client", types.ScopeFilesWrite)

	call := func(header, method, uri string, fields gin.H, wantCode int, out any) {
		t.Helper()
		url := "/api/v4/file/comments"
		if method == http.MethodPost {
			url += "/list"
		}
		body := gin.H{"uri": uri, "file_id": id}
		for key, value := range fields {
			body[key] = value
		}
		data, err := json.Marshal(body)
		require.NoError(t, err)
		req := httptest.NewRequest(method, url, bytes.NewReader(data))
		req.Header.Set(auth.AuthorizationHeader, header)
		req.Header.Set("Content-Type", "application/json")
		rec := httptest.NewRecorder()
		router.ServeHTTP(rec, req)
		require.Equal(t, http.StatusOK, rec.Code)
		var response struct {
			Code int
			Data json.RawMessage
		}
		require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &response))
		require.Equal(t, wantCode, response.Code, rec.Body.String())
		for _, marker := range []string{password, "@example.org", "cloudreve://", "access_mask", "checkout", "balance", "purchased", "email"} {
			require.NotContains(t, rec.Body.String(), marker)
		}
		if wantCode == 0 {
			require.Equal(t, "private, no-store", rec.Header().Get("Cache-Control"))
		} else {
			require.NotContains(t, rec.Body.String(), "private-message")
		}
		if out != nil {
			require.NoError(t, json.Unmarshal(response.Data, out))
		}
	}

	trace.Reset()
	const denied = serializer.CodeNoPermissionErr
	const invalid = serializer.CodeParamErr
	call("", "POST", first, nil, serializer.CodeCheckLogin, nil)
	call(thirdParty, "POST", first, nil, denied, nil)
	call(noFiles, "POST", first, nil, serializer.CodeInsufficientScope, nil)
	call(thirdParty, "PUT", first, gin.H{"body": content}, denied, nil)
	call(bob, "POST", mine, nil, denied, nil)
	call(bob, "POST", first, nil, denied, nil)
	call(bob, "PUT", first, gin.H{"body": content}, denied, nil)
	require.Zero(t, db.Purchase.Query().CountX(ctx))
	payment := db.Purchase.Create().SetBuyer(actor.ID).SetLink(a.ID).SetPaid(true).SetSeller(owner.ID).SetCost(27).SaveX(ctx)
	db.Purchase.Create().SetBuyer(actor.ID).SetLink(b.ID).SetPaid(true).SetSeller(owner.ID).SetCost(27).SaveX(ctx)
	call(bob, "POST", wrong, nil, denied, nil)
	call(bob, "POST", first+"?name=old", nil, invalid, nil)
	call(bob, "POST", first+"/../stale", nil, invalid, nil)
	call(bob, "POST", first, gin.H{"file_id": hashid.EncodeFileID(h, dir.ID)}, denied, nil)
	for _, fields := range []gin.H{{"page_size": 0}, {"page_size": 101}, {"status": "other"}, {"next_page_token": "bad"}} {
		call(bob, "POST", first, fields, invalid, nil)
	}
	for _, body := range []string{"   ", strings.Repeat("x", 4001), strings.Repeat("x", 129<<10)} {
		call(bob, "PUT", first, gin.H{"body": body}, invalid, nil)
	}

	var topic, reply, personal explorer.CommentResponse
	call(bob, "PUT", first, gin.H{"body": content}, 0, &topic)
	require.Equal(t, content, topic.Body)
	require.Equal(t, "shared", topic.Scope)
	require.Equal(t, shareID, topic.ShareID)
	require.Equal(t, &explorer.CommentAuthor{ID: actorID, Nickname: actor.Nick}, topic.Author)
	require.True(t, topic.CanReply && topic.CanEdit && topic.CanDelete && topic.CanResolve)
	call(alice, "PUT", mine, gin.H{"body": "personal-note"}, 0, &personal)
	require.Equal(t, "private", personal.Scope)
	require.Empty(t, personal.ShareID)
	list := func(header, uri string, fields gin.H) []explorer.CommentResponse {
		t.Helper()
		var result explorer.CommentListResponse
		call(header, "POST", uri, fields, 0, &result)
		require.NotNil(t, result.Comments)
		require.True(t, result.Pagination.IsCursor)
		return result.Comments
	}
	require.Empty(t, list(bob, second, nil))
	require.Len(t, list(alice, mine, nil), 2)
	visible := list(alice, first, nil)
	require.Len(t, visible, 1)
	require.Equal(t, topic.ID, visible[0].ID)
	require.False(t, visible[0].CanEdit)
	require.True(t, visible[0].CanDelete && visible[0].CanResolve)
	call(bob, "PUT", second, gin.H{"parent_id": topic.ID, "body": content}, denied, nil)
	call(bob, "POST", first, gin.H{"parent_id": personal.ID}, denied, nil)
	call(alice, "PUT", mine, gin.H{"parent_id": topic.ID, "body": "follow-up"}, 0, &reply)
	require.Equal(t, topic.ID, reply.ParentID)
	require.Equal(t, topic.ShareID, reply.ShareID)
	require.Equal(t, "shared", reply.Scope)
	require.Len(t, list(bob, first, gin.H{"parent_id": topic.ID}), 1)
	call(bob, "PATCH", first, gin.H{"id": topic.ID, "revision": 1, "body": content}, serializer.CodeConflict, nil)
	call(alice, "PATCH", mine, gin.H{"id": topic.ID, "revision": 2, "body": content}, denied, nil)
	call(bob, "PATCH", first, gin.H{"id": topic.ID, "revision": 2, "body": content, "resolved": true}, invalid, nil)
	call(alice, "PATCH", mine, gin.H{"id": topic.ID, "revision": 2, "resolved": true}, 0, nil)
	require.Empty(t, list(bob, first, nil))
	require.Len(t, list(bob, first, gin.H{"status": "resolved"}), 1)
	call(bob, "PUT", first, gin.H{"parent_id": topic.ID, "body": content}, serializer.CodeConflict, nil)
	call(bob, "PATCH", first, gin.H{"id": topic.ID, "revision": 3, "resolved": false}, 0, nil)
	call(bob, "PATCH", first, gin.H{"id": topic.ID, "revision": 4, "body": content + " updated"}, 0, nil)
	call(bob, "DELETE", first, gin.H{"id": topic.ID, "revision": 5}, 0, nil)
	deleted := list(bob, first, nil)
	require.Len(t, deleted, 1)
	require.Empty(t, deleted[0].Body)
	require.True(t, deleted[0].Deleted && deleted[0].CanReply && !deleted[0].CanEdit && !deleted[0].CanDelete)
	db.Purchase.DeleteOne(payment).ExecX(ctx)
	call(bob, "POST", first, nil, denied, nil)
	call(bob, "DELETE", first, gin.H{"id": reply.ID, "revision": 1}, denied, nil)
	require.Len(t, list(alice, mine, gin.H{"parent_id": topic.ID}), 1)

	// Audit entries are administrative events only. Listing or inspecting
	// unrelated file activity must never reveal even who commented here.
	events := map[string]int{}
	for _, entry := range db.Activity.Query().AllX(ctx) {
		require.Zero(t, entry.Target)
		require.NotContains(t, entry.Action, "list")
		if entry.Status == 0 {
			require.True(t, entry.Actor == actor.ID || entry.Actor == owner.ID)
			events[entry.Action]++
		}
	}
	require.Equal(t, map[string]int{"comment_create": 3, "comment_edit": 1, "comment_resolve": 1, "comment_reopen": 1, "comment_delete": 1}, events)
	require.Contains(t, trace.String(), "driver.Query:")
	for _, marker := range []string{password, "private-message", "personal-note", "follow-up", "cloudreve://"} {
		require.NotContains(t, trace.String(), marker)
	}
}
