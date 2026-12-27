package conf

import (
	"github.com/cloudreve/Cloudreve/v4/pkg/logging"
	"github.com/stretchr/testify/require"
	"os"
	"path/filepath"
	"testing"
)

func TestIniProvider(t *testing.T) {
	l := logging.NewConsoleLogger(logging.LevelError)
	path := filepath.Join(t.TempDir(), "nested", "conf.ini")
	_, err := NewIniConfigProvider(path, l)
	require.NoError(t, err)
	require.FileExists(t, path)
	require.NoError(t, os.WriteFile(path, []byte("[Database]\nType = mysql\nPassword233root"), 0600))
	_, err = NewIniConfigProvider(path, l)
	require.Error(t, err)
	require.NoError(t, os.WriteFile(path, []byte("[Database]\nType = mysql\nUser = root\nPassword:root\nName = v3"), 0600))
	p, err := NewIniConfigProvider(path, l)
	require.NoError(t, err)
	require.Equal(t, "root", p.Database().User)
	require.Equal(t, "root", p.Database().Password)
}
