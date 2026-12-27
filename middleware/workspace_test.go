package middleware

import (
	"fmt"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/cloudreve/Cloudreve/v4/pkg/logging"
	"github.com/cloudreve/Cloudreve/v4/pkg/util"
	"github.com/gin-gonic/gin"
	"github.com/stretchr/testify/require"
)

type workspaceRequestLog struct {
	logging.Logger
	last string
}

func (l *workspaceRequestLog) Info(format string, args ...any) {
	l.last = fmt.Sprintf(format, args...)
}

func TestWorkspaceRequestPrivacy(t *testing.T) {
	const route = "/api/v4/file/workspace"
	require.True(t, skipActivity(http.MethodPatch, route))
	require.True(t, skipActivity(http.MethodDelete, route+"/recent"))
	require.False(t, skipActivity(http.MethodPatch, "/api/v4/file/rename"))
	require.False(t, skipActivity(http.MethodDelete, "/api/v4/file"))
	require.False(t, skipActivity(http.MethodDelete, route+"-unrelated"))

	log := &workspaceRequestLog{Logger: logging.NewConsoleLogger(logging.LevelError)}
	r := gin.New()
	r.ContextWithFallback = true
	r.Use(func(c *gin.Context) { util.WithValue(c, logging.LoggerCtx{}, log) }, Logging())
	for _, path := range []string{route, route + "/:id", "/api/v4/file/unrelated",
		"/api/v4/share/received", "/api/v4/share/info/:id", "/s/:id", "/s/:id/:password"} {
		r.GET(path, func(c *gin.Context) { c.Status(http.StatusOK) })
	}
	for path, want := range map[string]string{
		route + "?q=private-query&next_page_token=private-cursor":               route,
		route + "/private-file":                                                 route + "/:id",
		"/api/v4/share/received?q=private-query&next_page_token=private-cursor": "/api/v4/share/received",
		"/api/v4/share/info/private-link?password=private-password":             "/api/v4/share/info/:id",
		"/s/private-link":                  "/s/:id",
		"/s/private-link/private-password": "/s/:id/:password",
		"/api/v4/file/unrelated?q=keep":    "/api/v4/file/unrelated?q=keep",
	} {
		log.last = ""
		r.ServeHTTP(httptest.NewRecorder(), httptest.NewRequest(http.MethodGet, path, nil))
		require.Contains(t, log.last, want)
		require.NotContains(t, log.last, "private-")
	}
}
