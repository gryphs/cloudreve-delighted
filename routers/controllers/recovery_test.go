package controllers

import (
	"encoding/json"
	"fmt"
	"net/http/httptest"
	"testing"

	"github.com/cloudreve/Cloudreve/v4/pkg/filemanager/fs"
	"github.com/cloudreve/Cloudreve/v4/pkg/filemanager/lock"
	"github.com/cloudreve/Cloudreve/v4/pkg/serializer"
	"github.com/cloudreve/Cloudreve/v4/service/explorer"
	"github.com/gin-gonic/gin"
	"github.com/stretchr/testify/require"
)

func TestRecoveryResponses(t *testing.T) {
	run := func(data gin.H, err error) (int, json.RawMessage, map[string]serializer.Response) {
		t.Helper()
		w := httptest.NewRecorder()
		c, _ := gin.CreateTestContext(w)
		respondRecovery(c, data, err)
		require.Equal(t, err != nil, c.IsAborted())
		if data != nil {
			require.Equal(t, "private, no-store", w.Header().Get("Cache-Control"))
		}
		var response struct {
			Code   int
			Data   json.RawMessage
			Errors map[string]serializer.Response `json:"aggregated_error"`
		}
		require.NoError(t, json.Unmarshal(w.Body.Bytes(), &response))
		return response.Code, response.Data, response.Errors
	}
	code, data, _ := run(nil, nil)
	require.Zero(t, code)
	require.Empty(t, data)
	code, data, _ = run(gin.H{"trashed": []explorer.TrashedFile{}}, nil)
	require.Zero(t, code)
	require.JSONEq(t, `{"trashed":[]}`, string(data))
	batch := serializer.NewAggregateError()
	batch.Add("cloudreve://trash/missing", fs.ErrPathNotExist)
	code, data, details := run(gin.H{"restored": []string{"cloudreve://trash/done"}}, fmt.Errorf("restore: %w", batch.Aggregate()))
	require.Equal(t, serializer.CodeBatchOperationNotFullyCompleted, code)
	require.JSONEq(t, `{"restored":["cloudreve://trash/done"]}`, string(data))
	require.Equal(t, fs.ErrPathNotExist.Code, details["cloudreve://trash/missing"].Code)
	code, data, _ = run(gin.H{"trashed": []explorer.TrashedFile{}}, fs.ErrLockConflict.WithError(lock.ConflictError{{Path: "cloudreve://my/locked"}}))
	require.Equal(t, serializer.CodeLockConflict, code)
	require.Contains(t, string(data), "cloudreve://my/locked")
	require.NotContains(t, string(data), "trashed")
}
