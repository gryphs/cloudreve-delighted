package explorer

import (
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/cloudreve/Cloudreve/v4/pkg/filemanager/fs"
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
	bind := func(query string) (*FileUpdateService, *gin.Context) {
		t.Helper()
		c, _ := gin.CreateTestContext(httptest.NewRecorder())
		c.Request = httptest.NewRequest("PUT", "/?uri=cloudreve://my/doc&"+query, nil)
		var request FileUpdateService
		require.NoError(t, c.ShouldBindQuery(&request))
		return &request, c
	}
	for _, query := range []string{"file_id=", "file_id=%", "file_id=a&file_id=b", "create_only=", "create_only=%",
		"create_only=false&create_only=true", "create_only=true&file_id=a", "create_only=true&previous=v"} {
		request, c := bind(query)
		_, _, err := request.writeOptions(c)
		require.Error(t, err, query)
	}
	for _, query := range []string{"", "create_only=false", "previous=v", "file_id=file&previous=v"} {
		request, c := bind(query)
		mode, opts, err := request.writeOptions(c)
		require.NoError(t, err)
		require.Equal(t, fs.ModeOverwrite, mode)
		require.Empty(t, opts)
		if strings.Contains(query, "file_id=") {
			require.Equal(t, RequestedFileID("file"), request.FileID)
		}
	}
	request, c := bind("create_only=true")
	mode, opts, err := request.writeOptions(c)
	require.NoError(t, err)
	require.Equal(t, fs.ModeNone, mode)
	o := &fs.FsOption{}
	for _, opt := range opts {
		opt.Apply(o)
	}
	require.True(t, o.EntityTypeNil)
}
