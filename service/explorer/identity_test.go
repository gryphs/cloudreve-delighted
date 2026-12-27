package explorer

import (
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/gin-gonic/gin"
	"github.com/stretchr/testify/require"
)

func TestIdentityOmittedAndMalformedJSON(t *testing.T) {
	bind := func(dst any, body string) error {
		c, _ := gin.CreateTestContext(httptest.NewRecorder())
		c.Request = httptest.NewRequest("POST", "/", strings.NewReader(body))
		return c.ShouldBindJSON(dst)
	}
	for _, request := range []func() any{
		func() any { return &SetCurrentVersionService{} },
		func() any { return &DeleteVersionService{} },
	} {
		const fields = `{"uri":"cloudreve://my/doc","version":"version"`
		require.NoError(t, bind(request(), fields+`}`))
		require.NoError(t, bind(request(), fields+`,"file_id":"file"}`))
		for _, raw := range []string{`null`, `""`, `1`, `[]`, `"first","file_id":"other"`, `"` + strings.Repeat("x", 101) + `"`} {
			require.Error(t, bind(request(), fields+`,"file_id":`+raw+`}`), raw)
		}
	}
	const fields = `{"uris":["cloudreve://my/doc"]`
	var legacy, guarded DeleteFileService
	require.NoError(t, bind(&legacy, fields+`}`))
	require.Nil(t, legacy.FileIDs)
	require.NoError(t, bind(&guarded, fields+`,"file_ids":["file"]}`))
	require.Equal(t, requestedFileIDs{"file"}, guarded.FileIDs)
	for _, raw := range []string{`null`, `[]`, `"file"`, `[null]`, `[""]`, `[1]`, `["first"],"file_ids":["other"]`} {
		require.Error(t, bind(&DeleteFileService{}, fields+`,"file_ids":`+raw+`}`), raw)
	}
}

func TestIdentityQueryBinding(t *testing.T) {
	c, _ := gin.CreateTestContext(httptest.NewRecorder())
	c.Request = httptest.NewRequest("PUT", "/?uri=cloudreve://my/doc&file_id=file", nil)
	var request FileUpdateService
	require.NoError(t, c.ShouldBindQuery(&request))
	require.Equal(t, requestedFileID("file"), request.FileID)
}
