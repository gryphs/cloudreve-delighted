package eventhub

import (
	"slices"
	"sync"

	"github.com/cloudreve/Cloudreve/v4/ent"
	"github.com/cloudreve/Cloudreve/v4/inventory"
	"github.com/cloudreve/Cloudreve/v4/pkg/hashid"
)

const MaxWatches = 8

// LiveHub is the ephemeral browser side of the event hub. Unlike a sync
// client, each tab has its own connection and re-reads on reconnect. Nothing
// from this hub is persisted in the offline FsEvent queue.
type LiveHub struct {
	mu         sync.Mutex
	closed     bool
	owners     map[int]map[*LiveClient]bool
	recipients map[string]map[*LiveClient]bool
	wg         sync.WaitGroup
}

func NewLiveHub() *LiveHub {
	return &LiveHub{
		owners:     make(map[int]map[*LiveClient]bool),
		recipients: make(map[string]map[*LiveClient]bool),
	}
}

// Watch is a share root resolved and authorized by DBFS. Ancestors are used
// to detect a root being trashed or restored. A single-file link must never
// use its virtual parent as the root.
type Watch struct {
	OwnerID, ShareID, RootID int
	Ancestors                []int
	Rights                   int
}

type Invalidation struct {
	Watch int                  `json:"watch,omitempty"`
	Kind  inventory.ChangeKind `json:"kind"`
	// Ancestors outside a share can affect availability, but an authorized
	// client should never learn when an unrelated parent was modified.
	RecheckOnly bool `json:"-"`
}

type LiveClient struct {
	hub     *LiveHub
	user    *ent.User
	hasher  hashid.Encoder
	session string
	keys    [2]string
	watches map[int]Watch
	pending map[Invalidation]struct{}
	wake    chan struct{}
	done    chan struct{}
	closed  bool
}

func addClient[K comparable](index map[K]map[*LiveClient]bool, key K, c *LiveClient) {
	if index[key] == nil {
		index[key] = make(map[*LiveClient]bool)
	}
	index[key][c] = true
}

func removeClient[K comparable](index map[K]map[*LiveClient]bool, key K, c *LiveClient) {
	delete(index[key], c)
	if len(index[key]) == 0 {
		delete(index, key)
	}
}

func (h *LiveHub) Connect(user *ent.User, hasher hashid.Encoder, session string) (*LiveClient, error) {
	h.mu.Lock()
	defer h.mu.Unlock()
	if h.closed {
		return nil, ErrEventHubClosed
	}
	c := &LiveClient{
		hub: h, user: &ent.User{ID: user.ID, GroupUsers: user.GroupUsers}, hasher: hasher, session: session,
		keys:    [2]string{hashid.EncodeUserID(hasher, user.ID), "group:" + hashid.EncodeGroupID(hasher, user.GroupUsers)},
		watches: make(map[int]Watch), pending: make(map[Invalidation]struct{}),
		wake: make(chan struct{}, 1), done: make(chan struct{}),
	}
	addClient(h.owners, user.ID, c)
	for _, key := range c.keys {
		addClient(h.recipients, key, c)
	}
	h.wg.Add(1)
	return c, nil
}

func (c *LiveClient) Watch(id int, watch Watch) bool {
	c.hub.mu.Lock()
	defer c.hub.mu.Unlock()
	if c.closed || id <= 0 || watch.OwnerID <= 0 || watch.ShareID <= 0 || watch.RootID <= 0 {
		return false
	}
	if _, exists := c.watches[id]; !exists && len(c.watches) >= MaxWatches {
		return false
	}
	// Do not drop writes queued during reauthorization of the same root.
	if previous, ok := c.watches[id]; ok && previous.OwnerID == watch.OwnerID && previous.ShareID == watch.ShareID && previous.RootID == watch.RootID {
		if previous.Rights != watch.Rights {
			c.enqueue(Invalidation{Watch: id, Kind: inventory.ChangeFiles})
		}
		c.watches[id] = watch
		return true
	}
	c.unwatch(id)
	c.watches[id] = watch
	addClient(c.hub.owners, watch.OwnerID, c)
	return true
}

func (c *LiveClient) Unwatch(id int) {
	c.hub.mu.Lock()
	defer c.hub.mu.Unlock()
	c.unwatch(id)
}

func (c *LiveClient) unwatch(id int) {
	old, ok := c.watches[id]
	if !ok {
		return
	}
	delete(c.watches, id)
	for event := range c.pending {
		if event.Watch == id {
			delete(c.pending, event)
		}
	}
	if old.OwnerID == c.user.ID {
		return
	}
	for _, w := range c.watches {
		if w.OwnerID == old.OwnerID {
			return
		}
	}
	removeClient(c.hub.owners, old.OwnerID, c)
}

func (c *LiveClient) Done() <-chan struct{} { return c.done }
func (c *LiveClient) Wake() <-chan struct{} { return c.wake }

// Coalesce by view, never by file. Even a very slow socket can have at most
// one entry per change kind per watch. Publishing never waits for I/O.
func (c *LiveClient) enqueue(event Invalidation) {
	c.pending[event] = struct{}{}
	select {
	case c.wake <- struct{}{}:
	default:
	}
}

func (c *LiveClient) Drain() []Invalidation {
	c.hub.mu.Lock()
	defer c.hub.mu.Unlock()
	events := make([]Invalidation, 0, len(c.pending))
	for event := range c.pending {
		events = append(events, event)
	}
	clear(c.pending)
	return events
}

func (c *LiveClient) matches(w Watch, change inventory.Change) bool {
	if w.OwnerID != change.OwnerID {
		return false
	}
	mask := inventory.View
	switch change.Kind {
	case inventory.ChangeShares:
		return w.ShareID == change.ShareID
	case inventory.ChangeDiscussion:
		if w.Rights&inventory.Comment == 0 || w.ShareID != change.ShareID {
			return false
		}
		mask |= inventory.Comment
	case inventory.ChangeFiles:
	default:
		return false
	}
	for _, node := range change.Path {
		if c.user.ID != w.OwnerID && len(node.Access) > 0 && inventory.Rights(node.Access, c.user, c.hasher)&mask != mask {
			return false
		}
		if node.ID == w.RootID {
			return true
		}
	}
	return false
}

func (h *LiveHub) Active() bool {
	h.mu.Lock()
	defer h.mu.Unlock()
	return !h.closed && len(h.owners) > 0
}

func (h *LiveHub) Publish(change inventory.Change) {
	h.mu.Lock()
	defer h.mu.Unlock()
	if h.closed {
		return
	}
	for c := range h.owners[change.OwnerID] {
		if change.Kind == inventory.ChangeLogout {
			if c.user.ID == change.OwnerID && c.session == change.SessionID {
				c.stop()
			}
			continue
		}
		if c.user.ID == change.OwnerID {
			c.enqueue(Invalidation{Kind: change.Kind})
		}
		for id, w := range c.watches {
			if c.matches(w, change) {
				c.enqueue(Invalidation{Watch: id, Kind: change.Kind})
			} else if change.Kind == inventory.ChangeFiles && w.OwnerID == change.OwnerID &&
				len(change.Path) > 0 && slices.Contains(w.Ancestors, change.Path[0].ID) {
				c.enqueue(Invalidation{Watch: id, RecheckOnly: true})
			}
		}
	}
	// The received list contains explicit grants only. An explicit user
	// denial takes precedence over membership of an invited group.
	for _, rules := range change.Recipients {
		for key, mask := range rules {
			if mask&inventory.View == 0 {
				continue
			}
			for c := range h.recipients[key] {
				if inventory.Rights(rules, c.user, c.hasher)&inventory.View != 0 {
					c.enqueue(Invalidation{Kind: inventory.ChangeReceived})
				}
			}
		}
	}
}

func (c *LiveClient) stop() {
	select {
	case <-c.done:
	default:
		close(c.done)
	}
}

// Close must be called by the serving goroutine after its socket is closed.
func (c *LiveClient) Close() {
	c.hub.mu.Lock()
	defer c.hub.mu.Unlock()
	if c.closed {
		return
	}
	c.closed = true
	c.stop()
	removeClient(c.hub.owners, c.user.ID, c)
	for _, w := range c.watches {
		removeClient(c.hub.owners, w.OwnerID, c)
	}
	for _, key := range c.keys {
		removeClient(c.hub.recipients, key, c)
	}
	c.hub.wg.Done()
}

func (h *LiveHub) Close() {
	h.mu.Lock()
	h.closed = true
	for _, clients := range h.owners {
		for c := range clients {
			c.stop()
		}
	}
	h.mu.Unlock()
	h.wg.Wait()
}
