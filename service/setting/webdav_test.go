package setting

import (
	"testing"

	"github.com/cloudreve/Cloudreve/v4/ent"
	"github.com/cloudreve/Cloudreve/v4/inventory/types"
	"github.com/cloudreve/Cloudreve/v4/pkg/boolset"
	"github.com/stretchr/testify/require"
)

func TestWebDAVRootCannotDiscardSearchFilters(t *testing.T) {
	permissions := &boolset.BooleanSet{}
	boolset.Set(types.GroupPermissionWebDAV, true, permissions)
	user := &ent.User{ID: 1, Edges: ent.UserEdges{Group: &ent.Group{Permissions: permissions}}}
	for _, base := range []string{"cloudreve://my/docs", "cloudreve://shareid:passcode@share/subfolder"} {
		s := CreateDavAccountService{Uri: base}
		_, err := s.validateAndGetBs(user)
		require.NoError(t, err)
		for _, raw := range []string{"?name=tax", "?category=document", "?type=bad", "?meta_=", "?name=%ZZ", "?updated_lte=bad"} {
			s.Uri = base + raw
			_, err = s.validateAndGetBs(user)
			require.Error(t, err, raw)
		}
	}
}
