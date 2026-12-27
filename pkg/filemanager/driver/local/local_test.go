package local

import (
	"bytes"
	"context"
	"io"
	"os"
	"path/filepath"
	"sync"
	"sync/atomic"
	"testing"

	"github.com/cloudreve/Cloudreve/v4/ent"
	"github.com/cloudreve/Cloudreve/v4/inventory/types"
	"github.com/cloudreve/Cloudreve/v4/pkg/filemanager/fs"
	"github.com/cloudreve/Cloudreve/v4/pkg/logging"
	"github.com/stretchr/testify/require"
)

func TestLocalUploadExclusiveAndOutOfOrder(t *testing.T) {
	ctx := context.Background()
	d := &Driver{
		Policy: &ent.StoragePolicy{Settings: &types.PolicySetting{ChunkSize: 4}},
		l:      logging.NewConsoleLogger(logging.LevelError),
	}
	path := filepath.Join(t.TempDir(), "files", "example")
	props := &fs.UploadProps{SavePath: path, Size: 9}
	session := &fs.UploadSession{Props: props}
	_, err := d.Token(ctx, session, &fs.UploadRequest{Props: props})
	require.NoError(t, err)
	put := func(offset int64, data string, mode fs.WriteMode) error {
		return d.Put(ctx, &fs.UploadRequest{
			File:   io.NopCloser(bytes.NewBufferString(data)),
			Offset: offset, Props: props, Mode: mode,
		})
	}
	require.NoError(t, put(8, "!", fs.ModeOverwrite))
	require.NoError(t, put(0, "abcd", fs.ModeOverwrite))
	require.NoError(t, put(4, "efgh", fs.ModeOverwrite))
	require.Error(t, put(10, "?", fs.ModeOverwrite))
	require.Error(t, put(-1, "?", fs.ModeOverwrite))
	require.ErrorIs(t, put(0, "?", fs.ModeNone), os.ErrExist)
	_, err = d.Token(ctx, session, &fs.UploadRequest{Props: props})
	require.ErrorIs(t, err, os.ErrExist)
	file, err := os.ReadFile(path)
	require.NoError(t, err)
	require.Equal(t, "abcdefgh!", string(file))
}

func TestLocalConcurrentCreate(t *testing.T) {
	ctx := context.Background()
	d := &Driver{l: logging.NewConsoleLogger(logging.LevelError)}
	path := filepath.Join(t.TempDir(), "contended")
	var wg sync.WaitGroup
	var successes atomic.Int32
	for i := range 12 {
		wg.Go(func() {
			err := d.Put(ctx, &fs.UploadRequest{
				File:  io.NopCloser(bytes.NewReader(bytes.Repeat([]byte{byte(i)}, 2048))),
				Props: &fs.UploadProps{SavePath: path, Size: 2048},
			})
			if err == nil {
				successes.Add(1)
			} else if !os.IsExist(err) {
				t.Errorf("unexpected write failure: %v", err)
			}
		})
	}
	wg.Wait()
	require.EqualValues(t, 1, successes.Load())
	data, err := os.ReadFile(path)
	require.NoError(t, err)
	require.Len(t, data, 2048)
	require.Equal(t, bytes.Repeat(data[:1], 2048), data)
}
