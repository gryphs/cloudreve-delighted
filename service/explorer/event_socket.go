package explorer

import (
	"context"
	"encoding/json"
	"net/http"
	"time"

	"github.com/cloudreve/Cloudreve/v4/application/dependency"
	"github.com/cloudreve/Cloudreve/v4/ent"
	"github.com/cloudreve/Cloudreve/v4/inventory"
	"github.com/cloudreve/Cloudreve/v4/pkg/filemanager/eventhub"
	"github.com/cloudreve/Cloudreve/v4/pkg/filemanager/fs"
	"github.com/cloudreve/Cloudreve/v4/pkg/filemanager/fs/dbfs"
	"github.com/gin-gonic/gin"
	"github.com/gorilla/websocket"
	"golang.org/x/time/rate"
)

const (
	eventBatchWindow  = 200 * time.Millisecond
	eventPingInterval = 25 * time.Second
	eventReadTimeout  = time.Minute
	eventWriteTimeout = 5 * time.Second
	eventCheckTimeout = 10 * time.Second
)

type eventFrame struct {
	Type    string                  `json:"type"`
	Watch   int                     `json:"watch,omitempty"`
	Changes []eventhub.Invalidation `json:"changes,omitempty"`
}

type eventCommand struct {
	Type  string `json:"type"`
	Watch int    `json:"watch"`
	URI   string `json:"uri,omitempty"`
}

type eventSocket struct {
	dep     dependency.Dep
	conn    *websocket.Conn
	client  *eventhub.LiveClient
	user    *ent.User
	ticket  eventTicket
	watches map[int]*fs.URI
}

func ServeEventSocket(c *gin.Context) {
	d := dependency.FromContext(c)
	ctx := c.Request.Context()
	settings := d.SettingProvider()
	sites := settings.AllSiteURLs(ctx)
	checkOrigin := func(r *http.Request) bool { return allowedEventOrigin(r, sites) }
	if !settings.EventHubEnabled(ctx) || !websocket.IsWebSocketUpgrade(c.Request) ||
		c.Request.URL.RawQuery != "" || c.Request.URL.ForceQuery || !checkOrigin(c.Request) {
		c.AbortWithStatus(http.StatusForbidden)
		return
	}
	ticket, ok := takeEventTicket(c.Request, d.KV())
	if !ok {
		c.AbortWithStatus(http.StatusUnauthorized)
		return
	}
	check, cancel := context.WithTimeout(ctx, eventCheckTimeout)
	u, err := d.UserClient().GetLoginUserByID(check, ticket.UserID)
	cancel()
	if err != nil || u == nil || u.ID != ticket.UserID || u.Edges.Group == nil {
		c.AbortWithStatus(http.StatusUnauthorized)
		return
	}
	client, err := d.EventHub().Live().Connect(u, d.HashIDEncoder(), ticket.Session.ID)
	if err != nil {
		c.AbortWithStatus(http.StatusServiceUnavailable)
		return
	}
	defer client.Close()
	upgrade := websocket.Upgrader{
		Subprotocols:     []string{eventProtocol},
		HandshakeTimeout: eventWriteTimeout,
		CheckOrigin:      checkOrigin,
	}
	conn, err := upgrade.Upgrade(c.Writer, c.Request, nil)
	if err != nil {
		return
	}
	socket := &eventSocket{dep: d, conn: conn, client: client, user: u, ticket: ticket, watches: make(map[int]*fs.URI)}
	socket.serve(ctx)
}

func (s *eventSocket) write(frame eventFrame) error {
	if err := s.conn.SetWriteDeadline(time.Now().Add(eventWriteTimeout)); err != nil {
		return err
	}
	return s.conn.WriteJSON(frame)
}

func (s *eventSocket) close(code int) {
	_ = s.conn.WriteControl(websocket.CloseMessage, websocket.FormatCloseMessage(code, ""), time.Now().Add(time.Second))
}

// The reader owns read deadlines and handles control frames even while the
// writer is waiting on the database. All application writes are serialized.
func (s *eventSocket) read(ctx context.Context, commands chan<- eventCommand, cancel context.CancelFunc) {
	defer cancel()
	s.conn.SetReadLimit(4096)
	_ = s.conn.SetReadDeadline(time.Now().Add(eventReadTimeout))
	s.conn.SetPongHandler(func(string) error {
		return s.conn.SetReadDeadline(time.Now().Add(eventReadTimeout))
	})
	limiter := rate.NewLimiter(4, 24)
	for {
		kind, data, err := s.conn.ReadMessage()
		if err != nil {
			return
		}
		var cmd eventCommand
		if kind != websocket.TextMessage || !limiter.Allow() || json.Unmarshal(data, &cmd) != nil ||
			cmd.Watch <= 0 || cmd.Watch > 1<<31-1 || (cmd.Type != "subscribe" && cmd.Type != "unsubscribe") {
			s.close(websocket.ClosePolicyViolation)
			return
		}
		select {
		case commands <- cmd:
		case <-ctx.Done():
			return
		}
	}
}

func (s *eventSocket) serve(parent context.Context) {
	ctx, cancel := context.WithDeadline(parent, s.ticket.Session.Expires)
	commands := make(chan eventCommand, eventhub.MaxWatches)
	readerDone := make(chan struct{})
	go func() {
		defer close(readerDone)
		s.read(ctx, commands, cancel)
	}()
	defer func() {
		cancel()
		_ = s.conn.Close()
		<-readerDone
	}()
	if s.write(eventFrame{Type: "ready"}) != nil {
		return
	}

	heartbeat := time.NewTicker(eventPingInterval)
	defer heartbeat.Stop()
	// Start at the first event, never reset on subsequent writes. This
	// bounds latency even while a large import is continuously publishing.
	var batch <-chan time.Time
	for {
		select {
		case <-ctx.Done():
			if ctx.Err() == context.DeadlineExceeded {
				s.close(4001)
			}
			return
		case <-s.client.Done():
			s.close(websocket.CloseGoingAway)
			return
		case <-s.client.Wake():
			if batch == nil {
				batch = time.After(eventBatchWindow)
			}
		case cmd := <-commands:
			if cmd.Type == "unsubscribe" {
				s.unwatch(cmd.Watch)
				continue
			}
			if !s.refreshUser(ctx) || !s.subscribe(ctx, cmd) {
				return
			}
		case <-batch:
			batch = nil
			changes := s.client.Drain()
			if len(changes) > 0 && (!s.refreshUser(ctx) || !s.deliver(ctx, changes)) {
				return
			}
		case <-heartbeat.C:
			if s.conn.WriteControl(websocket.PingMessage, nil, time.Now().Add(eventWriteTimeout)) != nil ||
				!s.refreshUser(ctx) || !s.deliver(ctx, nil) || s.write(eventFrame{Type: "heartbeat"}) != nil {
				return
			}
		}
	}
}

func (s *eventSocket) refreshUser(ctx context.Context) bool {
	ctx, cancel := context.WithTimeout(ctx, eventCheckTimeout)
	defer cancel()
	if !s.dep.SettingProvider().EventHubEnabled(ctx) {
		s.close(4003)
		return false
	}
	if !s.ticket.valid(s.dep.KV()) {
		s.close(4001)
		return false
	}
	u, err := s.dep.UserClient().GetLoginUserByID(ctx, s.user.ID)
	if err != nil || u == nil || u.ID != s.user.ID || u.Edges.Group == nil || u.Password != s.user.Password ||
		u.Email != s.user.Email || u.GroupUsers != s.user.GroupUsers {
		// Reconnect to rebuild explicit group subscriptions after a change.
		s.close(4001)
		return false
	}
	s.user = u
	return true
}

func (s *eventSocket) unwatch(id int) {
	delete(s.watches, id)
	s.client.Unwatch(id)
}

func (s *eventSocket) resolve(ctx context.Context, uri *fs.URI) (eventhub.Watch, error) {
	nav := dbfs.NewShareNavigator(s.user, s.dep.FileClient(), s.dep.ShareClient(), s.dep.Logger(),
		s.dep.SettingProvider().DBFS(ctx), s.dep.HashIDEncoder())
	defer nav.Recycle()
	return dbfs.ResolveShareWatch(ctx, nav, uri)
}

func (s *eventSocket) subscribe(ctx context.Context, cmd eventCommand) bool {
	ctx, cancel := context.WithTimeout(ctx, eventCheckTimeout)
	defer cancel()
	s.unwatch(cmd.Watch)
	uri, err := fs.NewUriFromString(cmd.URI)
	if err == nil && len(s.watches) < eventhub.MaxWatches {
		w, err := s.resolve(ctx, uri)
		if err == nil && s.client.Watch(cmd.Watch, w) {
			s.watches[cmd.Watch] = uri.Root()
			return s.write(eventFrame{Type: "subscribed", Watch: cmd.Watch}) == nil
		}
	}
	return s.write(eventFrame{Type: "revoked", Watch: cmd.Watch}) == nil
}

// Re-authorize affected roots before sending, and all roots on heartbeat
// (a time-limited share can expire without a write). A revoked watch only
// receives its client-assigned number, never a path, owner or file ID.
func (s *eventSocket) deliver(ctx context.Context, changes []eventhub.Invalidation) bool {
	ctx, cancel := context.WithTimeout(ctx, eventCheckTimeout)
	defer cancel()
	checked := make(map[int]eventhub.Watch)
	for _, change := range changes {
		if change.Watch > 0 {
			checked[change.Watch] = eventhub.Watch{}
		}
	}
	for id, uri := range s.watches {
		if _, ok := checked[id]; changes != nil && !ok {
			continue
		}
		w, err := s.resolve(ctx, uri)
		if ctx.Err() != nil {
			return false
		}
		if err != nil || !s.client.Watch(id, w) {
			s.unwatch(id)
			if s.write(eventFrame{Type: "revoked", Watch: id}) != nil {
				return false
			}
			continue
		}
		checked[id] = w
	}
	valid := changes[:0]
	for _, change := range changes {
		if change.Watch != 0 {
			w := checked[change.Watch]
			if change.RecheckOnly || w.ShareID == 0 || change.Kind == inventory.ChangeDiscussion && w.Rights&inventory.Comment == 0 {
				continue
			}
		}
		valid = append(valid, change)
	}
	if ctx.Err() != nil {
		return false
	}
	return len(valid) == 0 || s.write(eventFrame{Type: "changed", Changes: valid}) == nil
}
