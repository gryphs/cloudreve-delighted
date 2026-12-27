package serializer

import (
	"context"
	"encoding/json"
	"testing"

	"github.com/stretchr/testify/require"
)

func TestNodeResponseRoundTrip(t *testing.T) {
	type summary struct {
		ID    int
		Files []string
	}
	expected := summary{ID: 42, Files: []string{"a.txt", "照片.jpg"}}
	local := NewResponseWithGobData(context.Background(), expected)
	var decoded summary
	require.NoError(t, local.DecodeGobData(&decoded))
	require.Equal(t, expected, decoded)
	wire, err := json.Marshal(local)
	require.NoError(t, err)
	var remote Response
	require.NoError(t, json.Unmarshal(wire, &remote))
	var pointer *summary
	require.NoError(t, remote.DecodeGobData(&pointer))
	require.Equal(t, &expected, pointer)
	require.Error(t, remote.DecodeGobData(new(int)))
}

func TestNodeResponseMalformedData(t *testing.T) {
	for _, data := range []any{nil, "", "x", "%%%", "aGVsbG8=", []byte{}, []byte{1, 2}, 12, map[string]string{}} {
		r := Response{Data: data}
		require.Error(t, r.DecodeGobData(new(int)))
	}
}
