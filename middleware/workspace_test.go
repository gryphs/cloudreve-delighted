package middleware

import (
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/cloudreve/Cloudreve/v4/pkg/logging"
	"github.com/cloudreve/Cloudreve/v4/pkg/util"
	"github.com/gin-gonic/gin"
	"github.com/stretchr/testify/require"
)

type workspaceRequestLog struct {
	logging.Logger
	last   string
	errors []string
}

func (l *workspaceRequestLog) Info(format string, args ...any) {
	l.last = fmt.Sprintf(format, args...)
}

func (l *workspaceRequestLog) Error(format string, args ...any) {
	l.errors = append(l.errors, fmt.Sprintf(format, args...))
}

func TestWorkspaceRequestPrivacy(t *testing.T) {
	const route = "/api/v4/file/workspace"
	require.True(t, skipActivity(http.MethodPatch, route))
	require.True(t, skipActivity(http.MethodDelete, route+"/recent"))
	require.False(t, skipActivity(http.MethodPatch, "/api/v4/file/rename"))
	require.False(t, skipActivity(http.MethodDelete, "/api/v4/file"))
	require.False(t, skipActivity(http.MethodDelete, route+"-unrelated"))
}

func TestIncomingRoutePrivacy(t *testing.T) {
	log := &workspaceRequestLog{Logger: logging.NewConsoleLogger(logging.LevelError)}
	r := gin.New()
	r.ContextWithFallback = true
	r.Use(func(c *gin.Context) { util.WithValue(c, logging.LoggerCtx{}, log) }, Logging())
	handler := func(c *gin.Context) {
		_ = c.Error(errors.New("private-handler-error"))
		c.Status(http.StatusOK)
	}
	const route = "/api/v4/file/workspace"
	for _, path := range []string{route, route + "/:id", "/api/v4/file/unrelated", "/api/v4/file", "/api/v4/file/search",
		"/api/v4/share/received", "/api/v4/share/info/:id", "/s/:id", "/s/:id/:password",
		"/f/:id/:name", "/api/v4/file/content/:id/:speed/:name", "/api/v4/slave/file/content/:nodeId/:id/:speed/:name",
		"/api/v4/file/archive/:session/archive.zip", "/dav/*path"} {
		r.GET(path, handler)
	}
	r.NoRoute(func(c *gin.Context) {
		if c.Request.URL.Path == "/home" || strings.HasPrefix(c.Request.URL.Path, "/assets/") {
			handler(c)
			return
		}
		c.Status(http.StatusNotFound)
	})
	for path, want := range map[string]string{
		route + "?q=private-query&next_page_token=private-cursor":               route,
		route + "/private-file":                                                 route + "/:id",
		"/api/v4/share/received?q=private-query&next_page_token=private-cursor": "/api/v4/share/received",
		"/api/v4/share/info/private-link?password=private-password":             "/api/v4/share/info/:id",
		"/s/private-link":                        "/s/:id",
		"/s/private-link/private-password":       "/s/:id/:password",
		"/api/v4/file/unrelated?q=private-value": "/api/v4/file/unrelated",
		"/home?path=cloudreve%3A%2F%2Fprivate-link%3Aprivate-password%40share%2F": "[frontend]",
		"/assets/private-asset.js": "[frontend]",
		"/api/v4/file?uri=cloudreve%3A%2F%2Fprivate-link%3Aprivate-password%40share%2F": "/api/v4/file",
		"/api/v4/file/search?q=private-term":                                            "/api/v4/file/search",
		"/dav/private-folder/private-doc":                                               "[webdav]",
		"/f/private-link/private-doc?sign=private-signature":                            "[download]",
		"/api/v4/file/content/private-id/0/private-doc?sign=private-signature":          "[download]",
		"/api/v4/slave/file/content/private-node/private-id/0/private-doc":              "[download]",
		"/api/v4/file/archive/private-session/archive.zip":                              "[download]",
		"/api/v4/no-such-route/private-error?token=private-token":                       "[unmatched]",
	} {
		t.Run(want, func(t *testing.T) {
			log.last = ""
			log.errors = nil
			recorder := httptest.NewRecorder()
			req := httptest.NewRequest(http.MethodGet, path, nil)
			req.RemoteAddr = "192.0.2.50:8080"
			r.ServeHTTP(recorder, req)
			require.Contains(t, log.last, fmt.Sprintf("%q", want))
			require.Contains(t, log.last, "[Incoming]")
			require.Contains(t, log.last, "GET")
			require.Contains(t, log.last, fmt.Sprint(recorder.Code))
			require.Contains(t, log.last, "192.0.2.50")
			require.NotContains(t, log.last, "private-")
			require.NotContains(t, log.last, "?")
			require.Empty(t, log.errors)
		})
	}
}
