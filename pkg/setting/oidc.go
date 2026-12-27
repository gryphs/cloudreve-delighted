package setting

import (
	"encoding/json"
	"errors"
	"net/url"

	"github.com/coreos/go-oidc/v3/oidc"
)

// OIDC issuers are HTTPS URLs without a query string or a fragment. Endpoint
// URLs may have query parameters but must not contain embedded credentials.
func ValidOIDCURL(raw string, issuer bool) bool {
	u, err := url.Parse(raw)
	return err == nil && u.Scheme == "https" && u.Hostname() != "" && u.User == nil &&
		u.Fragment == "" && (!issuer || (u.RawQuery == "" && !u.ForceQuery))
}

// ParseOIDCDiscovery validates imported metadata with the same requirements
// used for auto-discovery. The issuer must match the configured identity.
func ParseOIDCDiscovery(raw, issuer string) (*oidc.ProviderConfig, error) {
	var metadata oidc.ProviderConfig
	if len(raw) > 128*1024 || json.Unmarshal([]byte(raw), &metadata) != nil ||
		!ValidOIDCURL(metadata.IssuerURL, true) || metadata.IssuerURL != issuer ||
		!ValidOIDCURL(metadata.JWKSURL, false) || !ValidOIDCURL(metadata.TokenURL, false) ||
		!ValidOIDCURL(metadata.AuthURL, false) {
		return nil, errors.New("invalid OpenID Connect discovery document or issuer mismatch")
	}
	return &metadata, nil
}
