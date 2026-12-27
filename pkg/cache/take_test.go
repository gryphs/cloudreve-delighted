package cache

import (
	"crypto/rand"
	"os"
	"sync"
	"sync/atomic"
	"testing"

	"github.com/cloudreve/Cloudreve/v4/pkg/conf"
	"github.com/cloudreve/Cloudreve/v4/pkg/logging"
	"github.com/stretchr/testify/require"
)

func TestTakeOnce(t *testing.T) {
	logger := logging.NewConsoleLogger(logging.LevelError)
	exercise := func(t *testing.T, store Driver) {
		key := "test-state-" + rand.Text()
		require.NoError(t, store.Set(key, "one-time-state", 30))
		var successes atomic.Int32
		var wg sync.WaitGroup
		for range 24 {
			wg.Go(func() {
				if data, ok := store.Take(key); ok {
					if data != "one-time-state" {
						t.Errorf("unexpected value: %v", data)
					}
					successes.Add(1)
				}
			})
		}
		wg.Wait()
		require.EqualValues(t, 1, successes.Load())
		_, found := store.Get(key)
		require.False(t, found)
	}
	t.Run("memory", func(t *testing.T) { exercise(t, NewMemoStore("", logger)) })
	t.Run("redis", func(t *testing.T) {
		server := os.Getenv("CLOUDREVE_TEST_REDIS")
		if server == "" {
			t.Skip("set CLOUDREVE_TEST_REDIS to a disposable local Redis instance")
		}
		store := NewRedisStore(logger, 3, &conf.Redis{Network: "tcp", Server: server, DB: "0"})
		defer store.pool.Close()
		exercise(t, store)
	})
}
