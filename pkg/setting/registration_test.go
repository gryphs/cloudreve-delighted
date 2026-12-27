package setting

import (
	"strings"
	"testing"

	"github.com/stretchr/testify/require"
)

func TestRegistrationDomain(t *testing.T) {
	for _, raw := range []string{" Bücher.Example. ", "xn--bcher-kva.EXAMPLE", "bücher。example"} {
		domain, err := RegistrationDomain(raw)
		require.NoError(t, err)
		require.Equal(t, "xn--bcher-kva.example", domain)
	}
	for _, raw := range []string{"", ".", "..", ".invalid", "invalid..example", "foo..",
		"user@test.org", "*.test", "bad host", "host:80", "https://example.com", "x;y",
		"-bad.org", "foo-.org", "a_b.org", strings.Repeat("x", 64) + ".org", strings.Repeat("x.", 128)} {
		_, err := RegistrationDomain(raw)
		require.Error(t, err, raw)
	}
}
