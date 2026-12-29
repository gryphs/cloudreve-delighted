package middleware

import (
	"bytes"
	"context"
	"net/http"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/cloudreve/Cloudreve/v4/application/dependency"
	"github.com/cloudreve/Cloudreve/v4/ent"
	"github.com/cloudreve/Cloudreve/v4/inventory"
	"github.com/cloudreve/Cloudreve/v4/pkg/logging"
	"github.com/cloudreve/Cloudreve/v4/pkg/util"
	"github.com/gin-gonic/gin"
)

type resultWriter struct {
	gin.ResponseWriter
	code int
}

// Cloudreve returns application errors in the code field of an HTTP 200 response.
// Inspect only the number at the start of the response, never buffer the payload.
func (w *resultWriter) Write(p []byte) (int, error) {
	const prefix = `{"code":`
	if bytes.HasPrefix(p, []byte(prefix)) {
		raw := p[len(prefix):min(len(p), len(prefix)+12)]
		if i := bytes.IndexAny(raw, ",}"); i > 0 {
			w.code, _ = strconv.Atoi(string(raw[:i]))
		}
	}
	return w.ResponseWriter.Write(p)
}

func isWorkspaceRoute(route string) bool {
	switch route {
	case "/api/v4/file/workspace", "/api/v4/file/workspace/:id", "/api/v4/file/workspace/recent":
		return true
	}
	return false
}

func skipActivity(method, route string) bool {
	if isWorkspaceRoute(route) {
		return true
	}
	if method == http.MethodGet && !strings.HasPrefix(route, "/dav/") ||
		method == http.MethodHead || method == http.MethodOptions || method == "PROPFIND" || strings.HasSuffix(route, "/refresh") {
		return true
	}
	// Read-only queries use POST as well, but contain no operations to audit.
	if method == http.MethodPost {
		switch route {
		case "/api/v4/file/comments/list", "/api/v4/file/events/ticket":
			return true
		case "/api/v4/admin/settings", "/api/v4/admin/user", "/api/v4/admin/group", "/api/v4/admin/share", "/api/v4/admin/policy", "/api/v4/admin/file", "/api/v4/admin/task", "/api/v4/admin/blob", "/api/v4/admin/node", "/api/v4/session/prepare":
			return true
		}
	}
	return false
}

// Activity records route templates only. Never log query strings, tokens or body content.
func Activity(d dependency.Dep) gin.HandlerFunc {
	return func(c *gin.Context) {
		route := c.FullPath()
		if skipActivity(c.Request.Method, route) || d.SettingProvider() == nil || !d.SettingProvider().AuditEnabled(c) {
			c.Next()
			return
		}
		var mu sync.Mutex
		files := make(map[int]string)
		util.WithValue(c, inventory.ActivityCtx{}, func(id int, action string) {
			mu.Lock()
			files[id] = action
			mu.Unlock()
		})
		w := &resultWriter{ResponseWriter: c.Writer}
		// WebDAV may stream arbitrary file bytes. Never inspect their contents.
		if !strings.HasPrefix(route, "/dav") {
			c.Writer = w
		}
		c.Next()
		status := w.code
		if w.Status() >= 400 {
			status = w.Status()
		}
		actor := inventory.UserIDFromContext(c)
		if u := inventory.UserFromContext(c); u != nil && u.ID > 0 {
			actor = u.ID
		}
		mu.Lock()
		defer mu.Unlock()
		if len(files) == 0 {
			// A multipart upload can span thousands of requests. Record the final
			// file event and failed parts, but skip successful intermediate parts.
			if strings.Contains(route, "/upload/:sessionId") && status == 0 {
				return
			}
			files[0] = c.Request.Method + " " + route
		}
		ctx, cancel := context.WithTimeout(context.WithoutCancel(c.Request.Context()), 5*time.Second)
		defer cancel()
		db := d.DBClient()
		agent := []rune(c.Request.UserAgent())
		ua := string(agent[:min(len(agent), 512)])
		cid, ip := logging.CorrelationID(c).String(), c.ClientIP()
		rows := make([]*ent.ActivityCreate, 0, min(len(files), 100))
		flush := func() error {
			err := db.Activity.CreateBulk(rows...).Exec(ctx)
			rows = rows[:0]
			return err
		}
		for id, action := range files {
			rows = append(rows, db.Activity.Create().SetActor(actor).SetTarget(id).SetAction(action).
				SetStatus(status).SetIP(ip).SetAgent(ua).SetCorrelationID(cid))
			if len(rows) == 100 {
				if err := flush(); err != nil {
					d.Logger().Warning("Failed to record activity: %s", err)
					return
				}
			}
		}
		if len(rows) > 0 {
			if err := flush(); err != nil {
				d.Logger().Warning("Failed to record activity: %s", err)
			}
		}
	}
}
