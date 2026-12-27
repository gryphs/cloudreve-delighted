package webdav

import (
	"encoding/xml"
	"testing"

	"github.com/cloudreve/Cloudreve/v4/pkg/filemanager/fs"
	"github.com/stretchr/testify/require"
)

type davMetadataFile struct{ fs.File }

func (davMetadataFile) Metadata() map[string]string {
	return map[string]string{
		"dav:bad-key":         "",
		"dav:DAV:|":           "",
		"dav:urn:test|rating": `{"l":"en","i":"Zm91cg=="}`,
		"other":               "ignored",
	}
}

func TestDeadPropertiesSkipMalformedNames(t *testing.T) {
	m := metadataDeadProps{f: davMetadataFile{}}
	props, err := m.DeadProps()
	require.NoError(t, err)
	name := xml.Name{Space: "urn:test", Local: "rating"}
	require.Len(t, props, 1)
	require.Equal(t, "four", string(props[name].InnerXML))
	require.Equal(t, "en", props[name].Lang)
}
