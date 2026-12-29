package eventhub

import (
	"sync"
	"testing"
	"time"

	"github.com/cloudreve/Cloudreve/v4/ent"
	"github.com/cloudreve/Cloudreve/v4/inventory"
	"github.com/cloudreve/Cloudreve/v4/inventory/types"
	"github.com/cloudreve/Cloudreve/v4/pkg/hashid"
	"github.com/stretchr/testify/require"
)

func TestLiveHubIsolation(t *testing.T) {
	h := NewLiveHub()
	defer h.Close()
	encoder, err := hashid.New("live-events")
	require.NoError(t, err)
	open := func(uid int, session string) *LiveClient {
		c, err := h.Connect(&ent.User{ID: uid, GroupUsers: 2}, encoder, session)
		require.NoError(t, err)
		return c
	}
	first, second, other := open(1, "a"), open(1, "b"), open(3, "c")
	defer first.Close()
	defer second.Close()
	defer other.Close()
	change := inventory.Change{OwnerID: 1, Kind: inventory.ChangeFiles, Path: []inventory.ChangeNode{{ID: 7}, {ID: 4}, {ID: 1}}}
	for range 10000 {
		h.Publish(change)
	}
	for _, c := range []*LiveClient{first, second} {
		require.Equal(t, []Invalidation{{Kind: inventory.ChangeFiles}}, c.Drain())
		require.Len(t, c.wake, 1)
	}
	require.Empty(t, other.Drain())
	watch := Watch{OwnerID: 1, ShareID: 45, RootID: 7, Rights: inventory.View | inventory.Comment, Ancestors: []int{4, 1}}
	require.True(t, other.Watch(9, watch))
	h.Publish(inventory.Change{OwnerID: 1, Kind: inventory.ChangeFiles, Path: []inventory.ChangeNode{{ID: 4}}})
	require.Equal(t, []Invalidation{{Watch: 9, RecheckOnly: true}}, other.Drain())
	require.True(t, other.Watch(9, watch))
	require.Empty(t, other.Drain())
	watch.Rights |= inventory.Modify
	require.True(t, other.Watch(9, watch))
	require.Equal(t, []Invalidation{{Watch: 9, Kind: inventory.ChangeFiles}}, other.Drain())
	require.True(t, other.Watch(10, Watch{OwnerID: 1, ShareID: 46, RootID: 4}))
	h.Publish(change)
	require.ElementsMatch(t, []Invalidation{{Watch: 9, Kind: inventory.ChangeFiles}, {Watch: 10, Kind: inventory.ChangeFiles}}, other.Drain())
	change.Path[0].ID = 8
	h.Publish(change)
	require.Equal(t, []Invalidation{{Watch: 10, Kind: inventory.ChangeFiles}}, other.Drain(), "single-file shares exclude siblings")
	change.Path[0].ID = 7
	denied := types.AccessRules{"group:" + hashid.EncodeGroupID(encoder, 2): inventory.View, hashid.EncodeUserID(encoder, 3): 0}
	change.Path[0].Access = denied
	h.Publish(change)
	require.Empty(t, other.Drain())
	change.Path[0].Access = nil
	change.Kind = inventory.ChangeDiscussion
	h.Publish(change)
	require.Empty(t, other.Drain(), "private comment")
	change.ShareID = 46
	h.Publish(change)
	require.Empty(t, other.Drain(), "different share or no comment permission")
	change.ShareID = 45
	h.Publish(change)
	require.Equal(t, []Invalidation{{Watch: 9, Kind: inventory.ChangeDiscussion}}, other.Drain())
	other.Unwatch(9)
	other.Unwatch(10)
	h.Publish(inventory.Change{OwnerID: 1, Kind: inventory.ChangeShares, Recipients: []types.AccessRules{denied, {"everyone": inventory.View}}})
	require.Empty(t, other.Drain())
	h.Publish(inventory.Change{OwnerID: 1, Kind: inventory.ChangeShares, Recipients: []types.AccessRules{{hashid.EncodeUserID(encoder, 3): inventory.View}}})
	require.Equal(t, []Invalidation{{Kind: inventory.ChangeReceived}}, other.Drain())
	h.Publish(inventory.Change{OwnerID: 1, Kind: inventory.ChangeLogout, SessionID: "a"})
	select {
	case <-first.Done():
	default:
		t.Fatal("session was not disconnected")
	}
	select {
	case <-second.Done():
		t.Fatal("unrelated device disconnected")
	default:
	}
}

func TestLiveHubConcurrentShutdown(t *testing.T) {
	h := NewLiveHub()
	e, err := hashid.New("live-shutdown")
	require.NoError(t, err)
	var wg sync.WaitGroup
	for i := 1; i <= 16; i++ {
		c, err := h.Connect(&ent.User{ID: i, GroupUsers: 1}, e, "session")
		require.NoError(t, err)
		wg.Go(func() {
			defer c.Close()
			for j := 1; j <= 128; j++ {
				c.Watch(1, Watch{OwnerID: 2, ShareID: 1, RootID: 20})
				h.Publish(inventory.Change{Kind: inventory.ChangeFiles, OwnerID: 2})
				c.Drain()
				c.Unwatch(1)
			}
			<-c.Done()
		})
	}
	done := make(chan struct{})
	go func() { h.Close(); h.Close(); close(done) }()
	select {
	case <-done:
	case <-time.After(5 * time.Second):
		t.Fatal("failed to drain sockets")
	}
	wg.Wait()
	_, err = h.Connect(&ent.User{ID: 1}, e, "session")
	require.ErrorIs(t, err, ErrEventHubClosed)
}

func TestLiveHubLimitsAndUnsubscribe(t *testing.T) {
	h := NewLiveHub()
	defer h.Close()
	e, err := hashid.New("live-limits")
	require.NoError(t, err)
	c, err := h.Connect(&ent.User{ID: 1, GroupUsers: 1}, e, "session")
	require.NoError(t, err)
	defer c.Close()
	watch := Watch{OwnerID: 2, ShareID: 5, RootID: 20}
	for i := 1; i <= MaxWatches; i++ {
		require.True(t, c.Watch(i, watch))
	}
	require.False(t, c.Watch(0, watch))
	require.False(t, c.Watch(MaxWatches+1, watch))
	h.Publish(inventory.Change{Kind: inventory.ChangeShares, OwnerID: 2, ShareID: 5})
	for i := 1; i <= MaxWatches; i++ {
		c.Unwatch(i)
	}
	require.Empty(t, c.Drain())
	require.NotContains(t, h.owners, 2)
	require.True(t, c.Watch(MaxWatches+1, watch))
}
