package manager

import (
	"context"
	"crypto/rand"
	"os"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/cloudreve/Cloudreve/v4/pkg/cache"
	"github.com/cloudreve/Cloudreve/v4/pkg/conf"
	"github.com/cloudreve/Cloudreve/v4/pkg/filemanager/fs"
	"github.com/cloudreve/Cloudreve/v4/pkg/logging"
	"github.com/stretchr/testify/require"
)

func TestOutOfOrderChunkCompletion(t *testing.T) {
	logger := logging.NewConsoleLogger(logging.LevelError)
	exercise := func(t *testing.T, kv cache.Driver) {
		m := &manager{kv: kv}
		id := rand.Text()
		session := fs.UploadSession{
			Props:     &fs.UploadProps{UploadSessionID: id, Size: 31, ExpireAt: time.Now().Add(time.Minute)},
			ChunkSize: 10,
		}
		require.NoError(t, kv.Set(UploadSessionCachePrefix+id, session, 60))
		t.Cleanup(func() {
			_ = kv.Delete(UploadSessionCachePrefix, id)
			releaseUploadSessionLock(id)
		})
		for _, bad := range []int{-1, 4, 1000} {
			completed, err := m.MarkChunkUploaded(context.Background(), &session, bad)
			require.Error(t, err)
			require.False(t, completed)
		}
		for _, idx := range []int{3, 0, 0, 1} {
			completed, err := m.MarkChunkUploaded(context.Background(), &session, idx)
			require.NoError(t, err)
			require.False(t, completed)
		}
		var wg sync.WaitGroup
		var completions atomic.Int32
		for i := range 24 {
			wg.Go(func() {
				copy := session
				completed, err := m.MarkChunkUploaded(context.Background(), &copy, i%4)
				if err != nil {
					t.Errorf("mark chunk: %v", err)
				}
				if completed {
					completions.Add(1)
				}
			})
		}
		wg.Wait()
		require.EqualValues(t, 1, completions.Load())
		require.NoError(t, kv.Delete(UploadSessionCachePrefix, id))
		complete, err := m.MarkChunkUploaded(context.Background(), &session, 2)
		require.NoError(t, err)
		require.False(t, complete)
	}
	t.Run("memory", func(t *testing.T) { exercise(t, cache.NewMemoStore("", logger)) })
	t.Run("redis", func(t *testing.T) {
		server := os.Getenv("CLOUDREVE_TEST_REDIS")
		if server == "" {
			t.Skip("set CLOUDREVE_TEST_REDIS to a disposable local Redis instance")
		}
		exercise(t, cache.NewRedisStore(logger, 3, &conf.Redis{Network: "tcp", Server: server, DB: "0"}))
	})
}
