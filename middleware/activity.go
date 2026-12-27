package middleware

import (
	"fmt"
	"github.com/cloudreve/Cloudreve/v4/application/dependency"
	"github.com/cloudreve/Cloudreve/v4/inventory"
	"github.com/cloudreve/Cloudreve/v4/pkg/util"
	"github.com/gin-gonic/gin"
	"strings"
	"sync"
)

type resultWriter struct {
	gin.ResponseWriter
	code int
}

func (w *resultWriter) Write(p []byte) (int, error) {
	if len(p) > 8 && string(p[:8]) == "{\"code\":" {
		fmt.Sscanf(string(p[8:min(len(p), 30)]), "%d", &w.code)
	}
	return w.ResponseWriter.Write(p)
}

// Activity stores route templates only. Never log query strings, tokens or body content.
func Activity(d dependency.Dep) gin.HandlerFunc {
	return func(c *gin.Context) {
		route := c.FullPath()
		if c.Request.Method == "GET" || c.Request.Method == "OPTIONS" || strings.Contains(route, "/upload/:sessionId") || strings.HasSuffix(route, "/refresh") || d.SettingProvider() == nil || !d.SettingProvider().AuditEnabled(c) {
			c.Next()
			return
		}
		var mu sync.Mutex
		files := map[int]string{}
		util.WithValue(c, inventory.ActivityCtx{}, func(id int, action string) { mu.Lock(); defer mu.Unlock(); files[id] = action })
		w := &resultWriter{ResponseWriter: c.Writer}
		c.Writer = w
		c.Next()
		status := w.code
		if w.Status() >= 400 {
			status = w.Status()
		}
		actor := inventory.UserIDFromContext(c)
		mu.Lock()
		defer mu.Unlock()
		if len(files) == 0 {
			files[0] = c.Request.Method + " " + route
		}
		for id, action := range files {
			if err := d.DBClient().Activity.Create().SetActor(actor).SetTarget(id).SetAction(action).SetStatus(status).SetIP(c.ClientIP()).SetAgent(string([]rune(c.Request.UserAgent())[:min(len([]rune(c.Request.UserAgent())), 512)])).Exec(c); err != nil {
				d.Logger().Warning("Failed to record activity: %s", err)
			}
		}
	}
}
