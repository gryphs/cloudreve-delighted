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

func TestRuleValidation(t *testing.T) {
	h, err := hashid.New("rules")
	require.NoError(t, err)
	u := &ent.User{ID: 7, GroupUsers: 4, Edges: ent.UserEdges{Group: &ent.Group{}}}
	group := hashid.EncodeGroupID(h, 4)
	person := hashid.EncodeUserID(h, 11)
	require.True(t, ValidRules(u, types.AccessRules{"guest": View, "everyone": 0, "group:" + group: 3, person: 15}, h))
	for _, rule := range []types.AccessRules{
		{"guest": Modify}, {"everyone": -1}, {"guest": 17},
		{"group:" + person: 3}, {group: 3}, {"unknown:id": View}, {"": View},
	} {
		require.False(t, ValidRules(u, rule, h), "invalid rule %v", rule)
	}
	u.Edges.Group.Settings = &types.GroupSetting{RestrictGuests: true}
	require.False(t, ValidRules(u, types.AccessRules{"guest": View | Create}, h))
	require.True(t, ValidRules(u, types.AccessRules{"guest": 0, "everyone": View | Create}, h))
}

func TestCommentGrantIsExplicitAndAuthenticated(t *testing.T) {
	h, err := hashid.New("comment-roles")
	require.NoError(t, err)
	u := &ent.User{ID: 5, GroupUsers: 3, Edges: ent.UserEdges{Group: &ent.Group{}}}
	key := hashid.EncodeUserID(h, u.ID)
	require.Equal(t, 16, Comment)
	for _, mask := range []int{View, View | Modify, 15} {
		require.Zero(t, Rights(types.AccessRules{key: mask}, u, h)&Comment)
	}
	for _, mask := range []int{17, 21, 31} {
		require.True(t, ValidRules(u, types.AccessRules{key: mask}, h))
		require.Equal(t, mask, Rights(types.AccessRules{key: mask}, u, h))
	}
	for _, rules := range []types.AccessRules{{key: 16}, {key: 33}, {"guest": 17}} {
		require.False(t, ValidRules(u, rules, h))
	}
	require.Equal(t, View, Rights(types.AccessRules{"guest": 17}, &ent.User{}, h))
}
