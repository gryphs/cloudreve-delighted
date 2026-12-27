package explorer

import (
	"net/http/httptest"
	"testing"
	"time"

	"github.com/cloudreve/Cloudreve/v4/application/dependency"
	"github.com/cloudreve/Cloudreve/v4/ent"
	"github.com/cloudreve/Cloudreve/v4/inventory"
	"github.com/cloudreve/Cloudreve/v4/pkg/auth"
	"github.com/cloudreve/Cloudreve/v4/pkg/boolset"
	"github.com/cloudreve/Cloudreve/v4/pkg/hashid"
	"github.com/cloudreve/Cloudreve/v4/pkg/logging"
	"github.com/cloudreve/Cloudreve/v4/pkg/serializer"
	"github.com/cloudreve/Cloudreve/v4/pkg/util"
	"github.com/gin-gonic/gin"
	"github.com/golang-jwt/jwt/v5"
	"github.com/stretchr/testify/require"
)

func TestRecoveryOptionsRequireFirstPartyBeforeMutation(t *testing.T) {
	h, err := hashid.New("trash-test")
	require.NoError(t, err)
	secret := []byte("trash-test-secret")
	logger := logging.NewConsoleLogger(logging.LevelError)
	verifier := auth.NewTokenAuth(h, nil, secret, nil, logger, nil, nil)
	contextFor := func(uid int, client string) *gin.Context {
		t.Helper()
		c, engine := gin.CreateTestContext(httptest.NewRecorder())
		engine.ContextWithFallback = true
		c.Request = httptest.NewRequest("POST", "/api/v4/file/restore", nil)
		if uid > 0 {
			token, err := jwt.NewWithClaims(jwt.SigningMethodHS256, auth.Claims{
				TokenType: auth.TokenTypeAccess, ClientID: client,
				RegisteredClaims: jwt.RegisteredClaims{Subject: hashid.EncodeUserID(h, uid), ExpiresAt: jwt.NewNumericDate(time.Now().Add(time.Hour))},
			}).SignedString(secret)
			require.NoError(t, err)
			c.Request.Header.Set(auth.AuthorizationHeader, auth.TokenHeaderPrefix+token)
			_, err = verifier.VerifyAndRetrieveUser(c)
			require.NoError(t, err)
		}
		u := &ent.User{ID: uid}
		u.SetGroup(&ent.Group{Permissions: &boolset.BooleanSet{}})
		util.WithValue(c, inventory.UserCtx{}, u)
		util.WithValue(c, dependency.DepCtx{}, dependency.NewDependency(dependency.WithLogger(logger)))
		return c
	}
	for _, tc := range []struct {
		ctx  *gin.Context
		code int
	}{{contextFor(0, ""), serializer.CodeCheckLogin}, {contextFor(1, "oauth-client"), serializer.CodeNoPermissionErr}} {
		req := DeleteFileService{Report: true, Uris: []string{"cloudreve://my/item"}}
		items, err := req.Delete(tc.ctx)
		require.Nil(t, items)
		require.Equal(t, tc.code, serializer.Err(tc.ctx, err).Code)
		req.Uris = []string{"cloudreve://trash/item"}
		restored, err := req.Restore(tc.ctx)
		require.Nil(t, restored)
		require.Equal(t, tc.code, serializer.Err(tc.ctx, err).Code)
		req.Report = false
		req.Dst = util.ToPtr("cloudreve://my")
		_, err = req.Restore(tc.ctx)
		require.Equal(t, tc.code, serializer.Err(tc.ctx, err).Code)
	}
	first := contextFor(1, "")
	require.NoError(t, recoveryAccess(first))
	advanced := DeleteFileService{Uris: []string{"cloudreve://my/item"}, Report: true, SkipSoftDelete: true, UnlinkOnly: true}
	items, err := advanced.Delete(first)
	require.Nil(t, items)
	require.Equal(t, serializer.CodeNoPermissionErr, serializer.Err(first, err).Code)
	invalid := DeleteFileService{Uris: []string{"cloudreve://trash/item"}, Dst: util.ToPtr("")}
	_, err = invalid.Restore(first)
	require.Equal(t, serializer.CodeParamErr, serializer.Err(first, err).Code)
}
