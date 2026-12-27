package explorer

import (
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"testing"
	"time"

	"github.com/cloudreve/Cloudreve/v4/application/dependency"
	"github.com/cloudreve/Cloudreve/v4/ent"
	_ "github.com/cloudreve/Cloudreve/v4/ent/runtime"
	"github.com/cloudreve/Cloudreve/v4/inventory"
	"github.com/cloudreve/Cloudreve/v4/inventory/types"
	"github.com/cloudreve/Cloudreve/v4/pkg/auth"
	"github.com/cloudreve/Cloudreve/v4/pkg/boolset"
	"github.com/cloudreve/Cloudreve/v4/pkg/filemanager/fs"
	"github.com/cloudreve/Cloudreve/v4/pkg/filemanager/fs/dbfs"
	"github.com/cloudreve/Cloudreve/v4/pkg/hashid"
	"github.com/cloudreve/Cloudreve/v4/pkg/logging"
	"github.com/cloudreve/Cloudreve/v4/pkg/util"
	"github.com/gin-gonic/gin"
	"github.com/golang-jwt/jwt/v5"
	"github.com/stretchr/testify/require"
)

func TestExplorerPrivateStars(t *testing.T) {
	ctx := t.Context()
	db, err := ent.Open("sqlite3", filepath.Join(t.TempDir(), "explorer.db")+"?_fk=1")
	require.NoError(t, err)
	t.Cleanup(func() { require.NoError(t, db.Close()) })
	require.NoError(t, db.Schema.Create(ctx))
	group := db.Group.Create().SetName("user").SetPermissions(&boolset.BooleanSet{}).SaveX(ctx)
	owner := db.User.Create().SetNick("A").SetEmail("a@example.org").SetGroupID(group.ID).SaveX(ctx)
	root := db.File.Create().SetOwner(owner).SetName("").SetType(int(types.FileTypeFolder)).SaveX(ctx)
	doc := db.File.Create().SetOwner(owner).SetParent(root).SetName("doc").SetType(int(types.FileTypeFile)).SaveX(ctx)
	other := db.File.Create().SetOwner(owner).SetParent(root).SetName("folder").SetType(int(types.FileTypeFolder)).SaveX(ctx)
	db.WorkspaceEntry.Create().SetFileID(doc.ID).SetUserID(owner.ID).SetStarredAt(123).SetOpenedAt(456).SaveX(ctx)
	h, err := hashid.New("stars")
	require.NoError(t, err)
	logger := logging.NewConsoleLogger(logging.LevelError)
	d := dependency.NewDependency(dependency.WithDbClient(db), dependency.WithLogger(logger), dependency.WithHashIDEncoder(h))
	secret := []byte("stars-test-secret")
	verifier := auth.NewTokenAuth(h, nil, secret, nil, logger, nil, nil)
	session := func(client string) *gin.Context {
		c, engine := gin.CreateTestContext(httptest.NewRecorder())
		engine.ContextWithFallback = true
		c.Request = httptest.NewRequest(http.MethodGet, "/api/v4/file", nil)
		token, err := jwt.NewWithClaims(jwt.SigningMethodHS256, auth.Claims{
			TokenType: auth.TokenTypeAccess, ClientID: client, Scopes: []string{types.ScopeFilesRead},
			RegisteredClaims: jwt.RegisteredClaims{Subject: hashid.EncodeUserID(h, owner.ID), ExpiresAt: jwt.NewNumericDate(time.Now().Add(time.Hour))},
		}).SignedString(secret)
		require.NoError(t, err)
		c.Request.Header.Set(auth.AuthorizationHeader, auth.TokenHeaderPrefix+token)
		_, err = verifier.VerifyAndRetrieveUser(c)
		require.NoError(t, err)
		util.WithValue(c, dependency.DepCtx{}, d)
		util.WithValue(c, logging.LoggerCtx{}, logger)
		return c
	}
	summary := func(f *ent.File) *dbfs.File {
		return dbfs.OwnedFileSummary(owner, inventory.OwnedFile{File: f, Path: []string{f.Name}})
	}
	c := session("")
	starred := summary(doc)
	folder := summary(other)
	batch := fileStarBatch{}
	var responses [3]FileResponse
	for i, f := range []*dbfs.File{starred, folder, starred} {
		batch.add(owner, f, &responses[i])
	}
	batch.load(c, owner)
	require.Equal(t, util.ToPtr(true), responses[0].Starred)
	require.Equal(t, util.ToPtr(false), responses[1].Starred)
	require.Equal(t, responses[0].Starred, responses[2].Starred)
	info := singleFileResponse(c, owner, starred)
	require.Equal(t, util.ToPtr(true), info.Starred)
	require.Nil(t, info.OpenedAt)
	require.Nil(t, info.StarredAt)
	require.Nil(t, singleFileResponse(session("third-party"), owner, starred).Starred)
	require.Nil(t, singleFileResponse(c, &ent.User{}, starred).Starred)
	require.Nil(t, singleFileResponse(c, &ent.User{ID: owner.ID + 1}, starred).Starred)
	require.Nil(t, singleFileResponse(c, owner, summary(root)).Starred)
	for _, path := range []string{"cloudreve://share/doc", "cloudreve://trash/doc", "cloudreve://shared_with_me/doc"} {
		shared := summary(doc)
		shared.Path[1], err = fs.NewUriFromString(path)
		require.NoError(t, err)
		require.Nil(t, singleFileResponse(c, owner, shared).Starred)
	}
	doc.IsSymbolic = true
	require.Nil(t, singleFileResponse(c, owner, starred).Starred)
	doc.IsSymbolic = false
	doc.Edges.Metadata = []*ent.Metadata{{Name: dbfs.MetadataUploadSessionID}}
	require.Nil(t, singleFileResponse(c, owner, starred).Starred)
	doc.Edges.Metadata = nil

	require.NoError(t, db.Close())
	info = singleFileResponse(c, owner, starred)
	require.Nil(t, info.Starred)
	require.Equal(t, hashid.EncodeFileID(h, doc.ID), info.ID)
	require.Equal(t, doc.Name, info.Name)
}
