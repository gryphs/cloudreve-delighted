package routers

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/cloudreve/Cloudreve/v4/application/constants"
	"github.com/cloudreve/Cloudreve/v4/application/dependency"
	"github.com/cloudreve/Cloudreve/v4/ent"
	_ "github.com/cloudreve/Cloudreve/v4/ent/runtime"
	"github.com/cloudreve/Cloudreve/v4/inventory"
	"github.com/cloudreve/Cloudreve/v4/inventory/types"
	"github.com/cloudreve/Cloudreve/v4/middleware"
	"github.com/cloudreve/Cloudreve/v4/pkg/auth"
	"github.com/cloudreve/Cloudreve/v4/pkg/boolset"
	"github.com/cloudreve/Cloudreve/v4/pkg/filemanager/fs"
	"github.com/cloudreve/Cloudreve/v4/pkg/hashid"
	"github.com/cloudreve/Cloudreve/v4/pkg/logging"
	"github.com/cloudreve/Cloudreve/v4/pkg/serializer"
	"github.com/cloudreve/Cloudreve/v4/pkg/util"
	"github.com/cloudreve/Cloudreve/v4/service/explorer"
	"github.com/gin-gonic/gin"
	"github.com/golang-jwt/jwt/v5"
	"github.com/stretchr/testify/require"
)

func TestWorkspaceRoutes(t *testing.T) {
	ctx := t.Context()
	db, err := ent.Open("sqlite3", filepath.Join(t.TempDir(), "workspace.db")+"?_fk=1")
	require.NoError(t, err)
	t.Cleanup(func() { require.NoError(t, db.Close()) })
	require.NoError(t, db.Schema.Create(ctx))
	group := db.Group.Create().SetName("user").SetPermissions(&boolset.BooleanSet{}).SaveX(ctx)
	owner := db.User.Create().SetNick("Alice").SetEmail("a@example.org").SetGroupID(group.ID).SaveX(ctx)
	other := db.User.Create().SetNick("Bob").SetEmail("b@example.org").SetGroupID(group.ID).SaveX(ctx)
	root := db.File.Create().SetOwner(owner).SetName("").SetType(int(types.FileTypeFolder)).SaveX(ctx)
	folder := db.File.Create().SetOwner(owner).SetParent(root).SetName("部门 % #+").SetType(int(types.FileTypeFolder)).SaveX(ctx)
	doc := db.File.Create().SetOwner(owner).SetParent(folder).SetName("Plan?.txt").SetType(int(types.FileTypeFile)).
		SetPrimaryEntity(7).SetSize(20).SaveX(ctx)
	db.Metadata.Create().SetFile(doc).SetName("hidden").SetValue("secret").SaveX(ctx)
	db.Metadata.Create().SetFile(doc).SetName("public").SetValue("ok").SetIsPublic(true).SaveX(ctx)

	h, err := hashid.New("workspace-test")
	require.NoError(t, err)
	logger := logging.NewConsoleLogger(logging.LevelError)
	d := dependency.NewDependency(dependency.WithDbClient(db), dependency.WithHashIDEncoder(h), dependency.WithLogger(logger))
	secret := []byte("workspace-test-secret")
	verifier := auth.NewTokenAuth(h, nil, secret, nil, logger, nil, nil)
	token := func(uid int, client string) string {
		signed, err := jwt.NewWithClaims(jwt.SigningMethodHS256, auth.Claims{
			TokenType: auth.TokenTypeAccess, ClientID: client, Scopes: []string{types.ScopeFilesWrite},
			RegisteredClaims: jwt.RegisteredClaims{
				Subject: hashid.EncodeUserID(h, uid), ExpiresAt: jwt.NewNumericDate(time.Now().Add(time.Hour)),
			},
		}).SignedString(secret)
		require.NoError(t, err)
		return auth.TokenHeaderPrefix + signed
	}
	alice, bob, oauth := token(owner.ID, ""), token(other.ID, ""), token(owner.ID, "oauth-client")
	users := map[int]*ent.User{0: {}, owner.ID: owner, other.ID: other}
	r := gin.New()
	r.ContextWithFallback = true
	r.Use(func(c *gin.Context) {
		util.WithValue(c, dependency.DepCtx{}, d)
		_, err := verifier.VerifyAndRetrieveUser(c)
		require.NoError(t, err)
		middleware.SetUserCtxByUser(c, users[inventory.UserIDFromContext(c)])
		c.Next()
	})
	initWorkspaceRouter(r.Group("/api/v4/file", middleware.RequiredScopes(types.ScopeFilesRead)))

	call := func(authHeader, method, suffix string, body any, code int, out any) {
		t.Helper()
		var payload bytes.Buffer
		if body != nil {
			require.NoError(t, json.NewEncoder(&payload).Encode(body))
		}
		req := httptest.NewRequest(method, "/api/v4/file/workspace"+suffix, &payload)
		req.Header.Set(auth.AuthorizationHeader, authHeader)
		req.Header.Set("Content-Type", "application/json")
		rec := httptest.NewRecorder()
		r.ServeHTTP(rec, req)
		require.Equal(t, http.StatusOK, rec.Code)
		var res struct {
			Code int
			Data json.RawMessage
		}
		require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &res))
		require.Equal(t, code, res.Code, rec.Body.String())
		if code == 0 {
			require.Equal(t, "private, no-store", rec.Header().Get("Cache-Control"))
		}
		if out != nil {
			require.NoError(t, json.Unmarshal(res.Data, out))
		} else {
			require.True(t, len(res.Data) == 0 || string(res.Data) == "null", rec.Body.String())
		}
	}

	id := hashid.EncodeFileID(h, doc.ID)
	star := gin.H{"ids": []string{id}, "starred": true}
	for _, test := range []struct {
		method, path string
		body         any
	}{
		{"GET", "/storage", nil}, {"GET", "?view=largest", nil}, {"GET", "?view=versions", nil},
		{"GET", "?view=recent", nil}, {"GET", "?view=reviews", nil}, {"GET", "/" + id, nil}, {"PATCH", "", star}, {"DELETE", "/recent", nil},
	} {
		call("", test.method, test.path, test.body, serializer.CodeCheckLogin, nil)
		call(oauth, test.method, test.path, test.body, serializer.CodeNoPermissionErr, nil)
	}
	call(bob, "GET", "/"+id, nil, serializer.CodeFileNotFound, nil)
	call(bob, "PATCH", "", star, serializer.CodeFileNotFound, nil)
	call(alice, "GET", "/"+hashid.EncodeFileID(h, root.ID), nil, serializer.CodeFileNotFound, nil)
	for _, query := range []string{"", "?view=unknown", "?view=recent&page_size=101", "?view=recent&page_size=0", "?view=starred&next_page_token=bad", "?view=reviews&next_page_token=bad",
		"?view=largest&next_page_token=bad", "?view=versions&next_page_token=bad", "?view=recent&q=%00"} {
		call(alice, "GET", query, nil, serializer.CodeParamErr, nil)
	}
	for _, body := range []gin.H{
		{"ids": []string{id}}, {"ids": []string{id}, "starred": true, "opened": false},
		{"ids": []string{hashid.EncodeUserID(h, owner.ID)}, "opened": true},
		{"ids": []string{}, "opened": true}, {"ids": strings.Fields(strings.Repeat(id+" ", 101)), "starred": true},
	} {
		call(alice, "PATCH", "", body, serializer.CodeParamErr, nil)
	}
	var info explorer.FileResponse
	call(alice, "GET", "/"+id, nil, 0, &info)
	require.Equal(t, util.ToPtr(false), info.Starred)
	require.Nil(t, info.OpenedAt)
	require.Nil(t, info.HistoryBytes)
	require.Nil(t, info.HistoryCount)
	var largest explorer.WorkspaceListResponse
	call(alice, "GET", "?view=largest&q=plan", nil, 0, &largest)
	require.Len(t, largest.Files, 1)
	require.Equal(t, info.ID, largest.Files[0].ID)
	require.Equal(t, info.Capability, largest.Files[0].Capability)
	require.Equal(t, util.ToPtr(int64(0)), largest.Files[0].HistoryCount)
	require.Equal(t, util.ToPtr(int64(0)), largest.Files[0].HistoryBytes)
	var versions explorer.WorkspaceListResponse
	call(alice, "GET", "?view=versions", nil, 0, &versions)
	require.Empty(t, versions.Files)
	require.Zero(t, db.WorkspaceEntry.Query().CountX(ctx))

	// A file need not have a prior workspace entry to receive feedback. An
	// author can see comments through an authorized share, not this queue.
	const latest = int64(1234567890123456)
	db.FileComment.Create().SetAuthorID(other.ID).SetFileID(doc.ID).SetBody("sensitive feedback").
		SetShareID(123).SetCreatedAt(1).SetUpdatedAt(latest).SaveX(ctx)
	db.FileComment.Create().SetAuthorID(owner.ID).SetFileID(doc.ID).SetBody("personal note").
		SetCreatedAt(2).SetUpdatedAt(2).SaveX(ctx)
	db.FileComment.Create().SetAuthorID(owner.ID).SetFileID(doc.ID).SetBody("already resolved").
		SetResolved(true).SetCreatedAt(3).SetUpdatedAt(latest + 1).SaveX(ctx)
	var queue json.RawMessage
	call(alice, "GET", "?view=reviews&q=PLAN", nil, 0, &queue)
	for _, marker := range []string{"sensitive feedback", "personal note", "already resolved", "@example.org", "author", "share_id", "nickname", "body", "secret"} {
		require.NotContains(t, string(queue), marker)
	}
	var reviews explorer.WorkspaceListResponse
	require.NoError(t, json.Unmarshal(queue, &reviews))
	require.Len(t, reviews.Files, 1)
	require.Equal(t, id, reviews.Files[0].ID)
	require.Equal(t, 2, reviews.Files[0].OpenThreads)
	require.Equal(t, util.ToPtr(time.UnixMicro(latest).UTC()), reviews.Files[0].LastThreadAt)
	require.Equal(t, util.ToPtr(false), reviews.Files[0].Starred)
	require.True(t, reviews.Files[0].Owned)
	require.Zero(t, db.WorkspaceEntry.Query().CountX(ctx))
	call(bob, "GET", "?view=reviews", nil, 0, &reviews)
	require.Empty(t, reviews.Files)
	call(alice, "GET", "?view=reviews&q=feedback", nil, 0, &reviews)
	require.Empty(t, reviews.Files, "only filenames are searchable")

	call(alice, "PATCH", "", star, 0, nil)
	call(alice, "PATCH", "", gin.H{"ids": []string{id}, "opened": true}, 0, nil)
	var page explorer.WorkspaceListResponse
	call(alice, "GET", "?view=recent&q=plan", nil, 0, &page)
	require.True(t, page.Pagination.IsCursor)
	require.Equal(t, 30, page.Pagination.PageSize)
	require.Len(t, page.Files, 1)
	item := page.Files[0]
	require.True(t, item.Owned)
	require.NotEmpty(t, item.Capability)
	require.Equal(t, hashid.EncodeEntityID(h, 7), item.PrimaryEntity)
	require.Equal(t, map[string]string{"public": "ok"}, item.Metadata)
	require.Equal(t, util.ToPtr(true), item.Starred)
	require.NotNil(t, item.OpenedAt)
	require.NotNil(t, item.StarredAt)
	require.Zero(t, item.OpenThreads)
	require.Nil(t, item.LastThreadAt)
	call(alice, "GET", "?view=reviews", nil, 0, &reviews)
	require.Len(t, reviews.Files, 1)
	require.Equal(t, item.StarredAt, reviews.Files[0].StarredAt)
	require.Equal(t, item.OpenedAt, reviews.Files[0].OpenedAt)
	require.Equal(t, item.Starred, reviews.Files[0].Starred)
	require.Equal(t, item.Path, reviews.Files[0].Path)
	uri, err := fs.NewUriFromString(item.Path)
	require.NoError(t, err)
	require.Equal(t, constants.FileSystemMy, uri.FileSystem())
	require.Equal(t, []string{folder.Name, doc.Name}, uri.Elements())
	call(bob, "GET", "?view=starred", nil, 0, &page)
	require.Empty(t, page.Files)
	call(bob, "DELETE", "/recent", nil, 0, nil)
	db.File.UpdateOne(doc).SetParent(root).SetName("moved.txt").SaveX(ctx)
	call(alice, "GET", "/"+id, nil, 0, &info)
	require.Equal(t, "cloudreve://my/moved.txt", info.Path)
	require.Zero(t, info.OpenThreads)
	require.Nil(t, info.LastThreadAt)
	call(alice, "GET", "?view=reviews&q=moved", nil, 0, &reviews)
	require.Len(t, reviews.Files, 1)
	require.Equal(t, info.Path, reviews.Files[0].Path)
	require.Equal(t, item.OpenedAt, info.OpenedAt)
	require.Equal(t, item.StarredAt, info.StarredAt)
	call(alice, "DELETE", "/recent", nil, 0, nil)
	call(alice, "GET", "?view=recent", nil, 0, &page)
	require.Empty(t, page.Files)
	call(alice, "GET", "?view=starred", nil, 0, &page)
	require.Len(t, page.Files, 1)
	require.Nil(t, page.Files[0].OpenedAt)
	require.Equal(t, item.StarredAt, page.Files[0].StarredAt)
	call(alice, "PATCH", "", gin.H{"ids": []string{id}, "starred": false}, 0, nil)
	require.Zero(t, db.WorkspaceEntry.Query().CountX(ctx))

	// Summaries are private numeric totals. Storage views return ordinary
	// owned file summaries with history totals, never raw entity locations.
	policy := db.StoragePolicy.Create().SetName("local").SetType(string(types.PolicyTypeLocal)).
		SetDirNameRule("uploads").SetFileNameRule("{originname}").SetSettings(&types.PolicySetting{}).SaveX(ctx)
	entity := func(kind types.EntityType, source string, size int64) *ent.Entity {
		return db.Entity.Create().SetType(int(kind)).SetSize(size).SetSource(source).
			SetReferenceCount(1).SetStoragePolicyID(policy.ID).SetUserID(owner.ID).SaveX(ctx)
	}
	current := entity(types.EntityTypeVersion, "private/current", 20)
	old := entity(types.EntityTypeVersion, "private/old", 9)
	thumb := entity(types.EntityTypeThumbnail, "private/thumbnail", 3)
	db.File.UpdateOne(doc).SetPrimaryEntity(current.ID).AddEntities(current, old, thumb).ExecX(ctx)
	var storage json.RawMessage
	call(alice, "GET", "/storage", nil, 0, &storage)
	require.JSONEq(t, `{"current_bytes":20,"history_bytes":9,"auxiliary_bytes":3,"history_count":1}`, string(storage))
	call(bob, "GET", "/storage", nil, 0, &storage)
	require.JSONEq(t, `{"current_bytes":0,"history_bytes":0,"auxiliary_bytes":0,"history_count":0}`, string(storage))
	for _, view := range []string{"largest", "versions"} {
		var raw json.RawMessage
		call(alice, "GET", "?view="+view, nil, 0, &raw)
		for _, marker := range []string{"private/", "@example.org", "sensitive feedback", "secret", "source"} {
			require.NotContains(t, string(raw), marker)
		}
		var list explorer.WorkspaceListResponse
		require.NoError(t, json.Unmarshal(raw, &list))
		require.Len(t, list.Files, 1)
		require.Equal(t, id, list.Files[0].ID)
		require.Equal(t, info.Path, list.Files[0].Path)
		require.Equal(t, info.Capability, list.Files[0].Capability)
		require.Equal(t, hashid.EncodeEntityID(h, current.ID), list.Files[0].PrimaryEntity)
		require.Equal(t, util.ToPtr(int64(9)), list.Files[0].HistoryBytes)
		require.Equal(t, util.ToPtr(int64(1)), list.Files[0].HistoryCount)
		call(bob, "GET", "?view="+view, nil, 0, &list)
		require.Empty(t, list.Files)
	}
	require.Zero(t, db.WorkspaceEntry.Query().CountX(ctx))
	require.Equal(t, owner.Storage, db.User.GetX(ctx, owner.ID).Storage)
}
