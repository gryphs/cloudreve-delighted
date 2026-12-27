package cache

import (
	"github.com/cloudreve/Cloudreve/v4/pkg/logging"
	"github.com/stretchr/testify/require"
	"testing"
)

func TestDriver(t *testing.T) {
	var d Driver = NewMemoStore("", logging.NewConsoleLogger(logging.LevelError))
	require.NoError(t, d.Set("key", "value", 0))
	v, ok := d.Get("key")
	require.True(t, ok)
	require.Equal(t, "value", v)
	require.NoError(t, d.Sets(map[string]any{"one": "1", "two": "2"}, "setting_"))
	values, missing := d.Gets([]string{"one", "two", "three"}, "setting_")
	require.Equal(t, map[string]any{"one": "1", "two": "2"}, values)
	require.Equal(t, []string{"three"}, missing)
	require.NoError(t, d.Delete("setting_", "one", "two"))
	_, found := d.Get("setting_one")
	require.False(t, found)
	require.NoError(t, d.DeleteAll())
	_, found = d.Get("key")
	require.False(t, found)
}
