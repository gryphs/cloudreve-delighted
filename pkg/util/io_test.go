package util

import (
	"path/filepath"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

func TestExists(t *testing.T) {
	asserts := assert.New(t)
	asserts.True(Exists("io_test.go"))
	asserts.False(Exists("io_test.js"))
}

func TestCreatNestedFile(t *testing.T) {
	dir := filepath.Join(t.TempDir(), "test")
	// The first call creates the directory, the second reuses it.
	for _, name := range []string{"nest.txt", "direct.txt"} {
		path := filepath.Join(dir, name)
		file, err := CreatNestedFile(path)
		require.NoError(t, err)
		require.NoError(t, file.Close())
		assert.FileExists(t, path)
	}
}

func TestIsEmpty(t *testing.T) {
	asserts := assert.New(t)

	asserts.False(IsEmpty(""))
	asserts.False(IsEmpty("not_exist"))
}
