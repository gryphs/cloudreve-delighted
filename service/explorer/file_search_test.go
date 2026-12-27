package explorer

import (
	"net/http"
	"testing"

	"github.com/stretchr/testify/require"
)

func TestFileListJSONNegotiation(t *testing.T) {
	for _, test := range []struct {
		accept []string
		json   bool
	}{
		{nil, false},
		{[]string{"*/*"}, false},
		{[]string{"text/event-stream"}, false},
		{[]string{"application/json"}, true},
		{[]string{"application/json, text/plain, */*"}, true},
		{[]string{"Application/JSON; charset=utf-8"}, true},
		{[]string{"application/json;q=0.7, text/event-stream"}, false},
		{[]string{"text/event-stream;q=0.5", "application/json"}, false},
		{[]string{"application/json, text/event-stream;q=0"}, true},
		{[]string{"application/json;q=0"}, false},
		{[]string{"application/json;q=invalid"}, false},
		{[]string{"application/jsonp"}, false},
	} {
		h := http.Header{}
		for _, line := range test.accept {
			h.Add("Accept", line)
		}
		require.Equal(t, test.json, fileListJSON(h), "%v", test.accept)
	}
}
