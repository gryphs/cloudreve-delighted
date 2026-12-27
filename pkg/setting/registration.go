package setting

import (
	"fmt"
	"strings"

	"golang.org/x/net/idna"
)

// RegistrationDomain returns the same comparison key for Unicode domains
// and their ASCII (punycode) forms. Rules match entire domains, not suffixes.
func RegistrationDomain(raw string) (string, error) {
	domain, err := idna.Lookup.ToASCII(strings.TrimSpace(raw))
	domain = strings.TrimSuffix(domain, ".")
	if err != nil || len(domain) == 0 || len(domain) > 253 {
		return "", fmt.Errorf("invalid email domain")
	}
	for label := range strings.SplitSeq(domain, ".") {
		if len(label) == 0 || len(label) > 63 {
			return "", fmt.Errorf("invalid email domain label")
		}
	}
	return strings.ToLower(domain), nil
}
