package user

import (
	"context"
	"crypto/rand"
	"crypto/rsa"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"
	"time"

	"github.com/cloudreve/Cloudreve/v4/application/dependency"
	"github.com/cloudreve/Cloudreve/v4/ent"
	"github.com/cloudreve/Cloudreve/v4/ent/user"
	"github.com/cloudreve/Cloudreve/v4/inventory"
	"github.com/cloudreve/Cloudreve/v4/pkg/auth"
	"github.com/cloudreve/Cloudreve/v4/pkg/cache"
	"github.com/cloudreve/Cloudreve/v4/pkg/logging"
	"github.com/cloudreve/Cloudreve/v4/pkg/setting"
	"github.com/cloudreve/Cloudreve/v4/pkg/util"
	"github.com/gin-gonic/gin"
	"github.com/go-jose/go-jose/v4"
	"github.com/golang-jwt/jwt/v5"
	"github.com/pquerna/otp/totp"
	"github.com/stretchr/testify/require"
	"golang.org/x/oauth2"
)

type loginDep struct {
	dependency.Dep
	db *ent.Client
	kv cache.Driver
}

func (d loginDep) DBClient() *ent.Client     { return d.db }
func (d loginDep) KV() cache.Driver          { return d.kv }
func (d loginDep) TokenAuth() auth.TokenAuth { return mockTokens{} }

type mockTokens struct{ auth.TokenAuth }

func (mockTokens) Issue(context.Context, *auth.IssueTokenArgs) (*auth.Token, error) {
	return &auth.Token{}, nil
}

func TestOIDC(t *testing.T) {
	f := newRegistrationFixture(t)
	d := loginDep{f.dep, f.users.GetClient(), cache.NewMemoStore("", logging.NewConsoleLogger(logging.LevelError))}
	key, err := rsa.GenerateKey(rand.Reader, 2048)
	require.NoError(t, err)
	var issuer, nonce, challenge string
	audience := "client"
	expires := time.Now().Add(time.Hour)
	verified := true
	var linkUser *ent.User
	account := "sso@example.com"
	server := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		switch r.URL.Path {
		case "/.well-known/openid-configuration":
			json.NewEncoder(w).Encode(gin.H{"issuer": issuer, "authorization_endpoint": issuer + "/auth", "token_endpoint": issuer + "/token", "jwks_uri": issuer + "/keys", "id_token_signing_alg_values_supported": []string{"RS256"}})
		case "/keys":
			json.NewEncoder(w).Encode(jose.JSONWebKeySet{Keys: []jose.JSONWebKey{{Key: &key.PublicKey, KeyID: "test", Algorithm: "RS256", Use: "sig"}}})
		case "/token":
			if oauth2.S256ChallengeFromVerifier(r.FormValue("code_verifier")) != challenge {
				http.Error(w, "invalid verifier", 400)
				return
			}
			token := jwt.NewWithClaims(jwt.SigningMethodRS256, jwt.MapClaims{"sub": account, "email": account, "email_verified": verified, "nonce": nonce, "iss": issuer, "aud": audience, "exp": expires.Unix()})
			token.Header["kid"] = "test"
			signed, e := token.SignedString(key)
			if e != nil {
				t.Error(e)
			}
			json.NewEncoder(w).Encode(gin.H{"id_token": signed, "access_token": "example", "token_type": "Bearer"})
		default:
			http.NotFound(w, r)
		}
	}))
	defer server.Close()
	issuer = server.URL
	for k, v := range map[string]string{"oidc_enabled": "1", "oidc_signup": "1", "oidc_issuer": issuer, "oidc_client": "client", "oidc_secret": "example"} {
		require.NoError(t, d.db.Setting.Create().SetName(k).SetValue(v).Exec(context.Background()))
	}
	create := func(method string) *gin.Context {
		c := f.context(method, "https://cloudreve.example/api/v4/session/oidc")
		util.WithValue(c, dependency.DepCtx{}, d)
		util.WithValue(c, oauth2.HTTPClient, server.Client())
		if linkUser != nil {
			util.WithValue(c, inventory.UserCtx{}, linkUser)
		}
		return c
	}
	flow := func(badNonce bool) (any, error) {
		c := create("GET")
		result, e := oidcFlow(c, linkUser != nil)
		require.NoError(t, e)
		u, e := url.Parse(result.(string))
		require.NoError(t, e)
		state := u.Query().Get("state")
		require.Equal(t, "S256", u.Query().Get("code_challenge_method"))
		require.Contains(t, strings.Fields(u.Query().Get("scope")), "openid")
		require.NotEmpty(t, state)
		require.Contains(t, c.Writer.Header().Get("Set-Cookie"), "HttpOnly")
		nonce = u.Query().Get("nonce")
		challenge = u.Query().Get("code_challenge")
		require.NotEmpty(t, challenge)
		require.NotEmpty(t, nonce)
		if badNonce {
			nonce = "incorrect"
		}
		submit := func() (any, error) {
			c := create("POST")
			c.Request = httptest.NewRequestWithContext(c.Request.Context(), "POST", "/api/v4/session/oidc", strings.NewReader(`{"state":"`+state+`","code":"example"}`))
			c.Request.AddCookie(&http.Cookie{Name: "cr_oidc", Value: state})
			return oidcFlow(c, linkUser != nil)
		}
		result, e = submit()
		_, replayErr := submit()
		require.Error(t, replayErr)
		return result, e
	}
	audience = "unknown"
	_, err = flow(false)
	require.Error(t, err)
	audience = "client"
	expires = time.Now().Add(-time.Hour)
	_, err = flow(false)
	require.Error(t, err)
	expires = time.Now().Add(time.Hour)
	_, err = flow(true)
	require.Error(t, err)
	verified = false
	_, err = flow(false)
	require.Error(t, err)
	verified = true
	account = "admin@example.com"
	_, err = flow(false)
	require.Error(t, err)
	account = "sso@example.com"
	a, err := flow(false)
	require.NoError(t, err)
	document, err := json.Marshal(gin.H{"issuer": issuer, "authorization_endpoint": issuer + "/auth", "token_endpoint": issuer + "/token", "jwks_uri": issuer + "/keys"})
	require.NoError(t, err)
	require.NoError(t, d.db.Setting.Create().SetName("oidc_discovery").SetValue(string(document)).Exec(context.Background()))
	b, err := flow(false)
	require.NoError(t, err)
	require.Equal(t, a.(*BuiltinLoginResponse).User.ID, b.(*BuiltinLoginResponse).User.ID)

	ctx := context.Background()
	admin := d.db.User.UpdateOneID(1).SetStatus(user.StatusActive).SaveX(ctx)
	linkUser = admin
	_, err = flow(false) // This subject already belongs to the SSO user.
	require.Error(t, err)
	account = "bound@example.com"
	linked, err := flow(false)
	require.NoError(t, err)
	require.Equal(t, true, linked)
	_, err = flow(false)
	require.Error(t, err)
	linkUser = nil
	login, err := flow(false)
	require.NoError(t, err)
	require.Equal(t, "admin@example.com", login.(*BuiltinLoginResponse).User.Email)
	secret, err := totp.Generate(totp.GenerateOpts{Issuer: "local", AccountName: admin.Email})
	require.NoError(t, err)
	d.db.User.UpdateOneID(1).SetTwoFactorSecret(secret.Secret()).SaveX(ctx)
	challengeResult, err := flow(false)
	require.NoError(t, err)
	ticket := challengeResult.(gin.H)["two_factor"].(string)
	check := OtpValidationService{OTP: "invalid", SessionID: ticket}
	_, err = check.Verify2FA(create("POST"))
	require.Error(t, err)
	check.OTP, err = totp.GenerateCode(secret.Secret(), time.Now())
	require.NoError(t, err)
	u, err := check.Verify2FA(create("POST"))
	require.NoError(t, err)
	require.Equal(t, admin.ID, u.ID)
	_, err = check.Verify2FA(create("POST"))
	require.Error(t, err)
	d.db.User.UpdateOneID(1).SetStatus(user.StatusManualBanned).SaveX(ctx)
	_, err = flow(false)
	require.Error(t, err)
}

func TestOIDCEndpoint(t *testing.T) {
	for _, raw := range []string{"http://example.org", "https://", "https://name@example.org", "https://example.org/#foo"} {
		require.False(t, setting.ValidOIDCURL(raw, true), raw)
	}
	require.True(t, setting.ValidOIDCURL("https://login.example.org/realms/test", true))
}

func TestOIDCDiscovery(t *testing.T) {
	require.Equal(t, []string{"openid", "email", "profile", "calendar", "groups"}, oidcScopes("calendar,openid, groups email"))
	doc := `{"issuer":"https://login.example.org","jwks_uri":"https://login.example.org/jwks","token_endpoint":"https://login.example.org/token","authorization_endpoint":"https://login.example.org/auth"}`
	_, err := setting.ParseOIDCDiscovery(doc, "https://other.example.org")
	require.Error(t, err)
	_, err = setting.ParseOIDCDiscovery(strings.ReplaceAll(doc, "https://login.example.org/token", "http://login.example.org/token"), "https://login.example.org")
	require.Error(t, err)
	_, err = setting.ParseOIDCDiscovery(doc, "https://login.example.org")
	require.NoError(t, err)
}
