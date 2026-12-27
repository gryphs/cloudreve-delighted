package inventory

import (
	"github.com/cloudreve/Cloudreve/v4/ent"
	"github.com/cloudreve/Cloudreve/v4/inventory/types"
	"github.com/cloudreve/Cloudreve/v4/pkg/hashid"
	"github.com/stretchr/testify/require"
	"testing"
)

func TestRulePriority(t *testing.T) {
	h, err := hashid.New("rules")
	require.NoError(t, err)
	u := &ent.User{ID: 7, GroupUsers: 4}
	rules := types.AccessRules{"guest": View, "everyone": View | Create, "group:" + hashid.EncodeGroupID(h, 4): View | Modify}
	require.Equal(t, View, Rights(rules, &ent.User{}, h))
	require.Equal(t, View|Modify, Rights(rules, u, h))
	rules[hashid.EncodeUserID(h, 7)] = 0
	require.Zero(t, Rights(rules, u, h))
	require.Equal(t, View|Create, Rights(rules, &ent.User{ID: 9, GroupUsers: 5}, h))
	require.Equal(t, View, Rights(nil, u, h))
}
