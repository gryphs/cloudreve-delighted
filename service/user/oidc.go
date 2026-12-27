package user

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"fmt"
	"net/http"
	"net/mail"
	"slices"
	"strings"
	"time"

	"github.com/cloudreve/Cloudreve/v4/application/dependency"
	"github.com/cloudreve/Cloudreve/v4/ent"
	"github.com/cloudreve/Cloudreve/v4/ent/user"
	"github.com/cloudreve/Cloudreve/v4/inventory"
	"github.com/cloudreve/Cloudreve/v4/pkg/serializer"
	"github.com/cloudreve/Cloudreve/v4/pkg/setting"
	"github.com/cloudreve/Cloudreve/v4/pkg/util"
	"github.com/coreos/go-oidc/v3/oidc"
	"github.com/gin-gonic/gin"
	"golang.org/x/oauth2"
)

var oidcKeys = []string{"oidc_enabled", "oidc_client", "oidc_secret", "oidc_name", "oidc_issuer", "oidc_discovery", "oidc_scopes", "oidc_signup"}
var denied = serializer.NewError(serializer.CodeNoPermissionErr, "SSO 登录失败，请检查绑定、账号状态和身份提供商配置", nil)

func OIDCName(c *gin.Context) string {
	cfg, err := dependency.FromContext(c).SettingClient().Gets(c, []string{"oidc_enabled", "oidc_name"})
	if err != nil || cfg["oidc_enabled"] != "1" {
		return ""
	}
	if cfg["oidc_name"] == "" {
		return "SSO"
	}
	return cfg["oidc_name"]
}

func oidcProvider(ctx context.Context, issuer, document string) (*oidc.Provider, error) {
	if document != "" {
		config, err := setting.ParseOIDCDiscovery(document, issuer)
		if err != nil {
			return nil, err
		}
		return config.NewProvider(ctx), nil
	}
	provider, err := oidc.NewProvider(ctx, issuer)
	if err != nil {
		return nil, err
	}
	var metadata oidc.ProviderConfig
	if provider.Claims(&metadata) != nil || !setting.ValidOIDCURL(metadata.JWKSURL, false) ||
		!setting.ValidOIDCURL(metadata.AuthURL, false) || !setting.ValidOIDCURL(metadata.TokenURL, false) {
		return nil, denied
	}
	return provider, nil
}

func oidcScopes(extra string) []string {
	scopes := []string{oidc.ScopeOpenID, "email", "profile"}
	for _, scope := range strings.Fields(strings.ReplaceAll(extra, ",", " ")) {
		if !slices.Contains(scopes, scope) {
			scopes = append(scopes, scope)
		}
	}
	return scopes
}

// OIDC binds each authorization to an HttpOnly browser cookie and a server-side PKCE verifier.
func OIDC(c *gin.Context) (any, error) {
	return oidcFlow(c, strings.HasSuffix(c.FullPath(), "/link"))
}

func oidcFlow(c *gin.Context, link bool) (any, error) {
	d := dependency.FromContext(c)
	cfg, err := d.SettingClient().Gets(c.Request.Context(), oidcKeys)
	issuer := cfg["oidc_issuer"]
	if err != nil || cfg["oidc_enabled"] != "1" || !setting.ValidOIDCURL(issuer, true) || cfg["oidc_client"] == "" {
		return nil, denied
	}
	base := d.SettingProvider().SiteURL(c)
	redirect := base.JoinPath("session").String()
	uid := 0
	if link {
		actor := inventory.UserFromContext(c)
		if actor == nil || actor.ID <= 0 {
			return nil, denied
		}
		uid = actor.ID
	}
	// Reject callbacks after an issuer, client, account or redirect change.
	binding := sha256.Sum256([]byte(issuer + "\x00" + cfg["oidc_client"] + "\x00" + redirect + "\x00" + cfg["oidc_discovery"]))
	prefix := fmt.Sprintf("oidc_%d_%x_", uid, binding)
	const cookie = "cr_oidc"
	const cookiePath = "/api/v4/session/oidc"
	c.SetSameSite(http.SameSiteLaxMode)
	var req struct {
		Code  string `json:"code" binding:"required,max=8192"`
		State string `json:"state" binding:"required,max=128"`
	}
	var nonce, verifier string
	if c.Request.Method == http.MethodPost {
		state, err := c.Cookie(cookie)
		if err != nil || state == "" || c.ShouldBindJSON(&req) != nil || req.State != state {
			return nil, denied
		}
		item, ok := d.KV().Take(prefix + state)
		if !ok {
			return nil, denied
		}
		c.SetCookie(cookie, "", -1, cookiePath, "", base.Scheme == "https", true)
		value, _ := item.(string)
		nonce, verifier, ok = strings.Cut(value, " ")
		if !ok || nonce == "" || verifier == "" {
			return nil, denied
		}
	}
	ctx, cancel := context.WithTimeout(c.Request.Context(), 15*time.Second)
	defer cancel()
	provider, err := oidcProvider(ctx, issuer, cfg["oidc_discovery"])
	if err != nil {
		return nil, denied
	}
	conf := oauth2.Config{
		ClientID: cfg["oidc_client"], ClientSecret: cfg["oidc_secret"],
		Endpoint: provider.Endpoint(), RedirectURL: redirect, Scopes: oidcScopes(cfg["oidc_scopes"]),
	}
	if c.Request.Method == http.MethodGet {
		state, nonce, verifier := rand.Text(), rand.Text(), oauth2.GenerateVerifier()
		if d.KV().Set(prefix+state, nonce+" "+verifier, 300) != nil {
			return nil, denied
		}
		c.SetCookie(cookie, state, 300, cookiePath, "", base.Scheme == "https", true)
		return conf.AuthCodeURL(state, oidc.Nonce(nonce), oauth2.S256ChallengeOption(verifier)), nil
	}
	token, err := conf.Exchange(ctx, req.Code, oauth2.VerifierOption(verifier))
	if err != nil {
		return nil, denied
	}
	raw, _ := token.Extra("id_token").(string)
	id, err := provider.Verifier(&oidc.Config{ClientID: conf.ClientID}).Verify(ctx, raw)
	if err != nil || id.Nonce != nonce || id.Subject == "" {
		return nil, denied
	}
	key := fmt.Sprintf("%x", sha256.Sum256([]byte(id.Issuer+"\x00"+id.Subject)))
	if link {
		n, e := d.DBClient().User.Update().Where(user.ID(uid), user.StatusEQ(user.StatusActive), user.IdentityIsNil()).SetIdentity(key).Save(ctx)
		if e != nil || n != 1 {
			return nil, denied
		}
		return true, nil
	}
	account, err := d.DBClient().User.Query().Where(user.Identity(key)).WithGroup().Only(ctx)
	if ent.IsNotFound(err) && cfg["oidc_signup"] == "1" {
		var claims struct {
			Email    string `json:"email"`
			Verified bool   `json:"email_verified"`
		}
		if id.Claims(&claims) != nil || !claims.Verified {
			return nil, denied
		}
		addr, e := mail.ParseAddress(claims.Email)
		if e != nil || addr.Address != claims.Email {
			return nil, denied
		}
		// Never silently link an existing local account by email.
		uc, tx, tc, e := inventory.WithTx(ctx, d.UserClient())
		if e != nil {
			return nil, denied
		}
		defer inventory.Rollback(tx)
		account, e = uc.Create(tc, &inventory.NewUserArgs{Email: strings.ToLower(addr.Address), GroupID: d.SettingProvider().DefaultGroup(c), Status: user.StatusActive, PlainPassword: rand.Text()})
		if e != nil || account.ID == 1 || account.Update().SetIdentity(key).Exec(tc) != nil || inventory.Commit(tx) != nil {
			return nil, denied
		}
		account, err = d.UserClient().GetByID(context.WithValue(ctx, inventory.LoadUserGroup{}, true), account.ID)
	}
	if err != nil || account.Status != user.StatusActive {
		return nil, denied
	}
	if account.TwoFactorSecret != "" {
		ticket := rand.Text()
		if d.KV().Set("user_2fa_"+ticket, account.ID, 300) != nil {
			return nil, denied
		}
		return gin.H{"two_factor": ticket}, nil
	}
	util.WithValue(c, inventory.UserCtx{}, account)
	return IssueToken(c)
}
