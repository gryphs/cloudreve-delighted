package explorer

import (
	"context"
	"encoding/json"
	"errors"

	"github.com/cloudreve/Cloudreve/v4/pkg/filemanager/fs"
	"github.com/cloudreve/Cloudreve/v4/pkg/filemanager/fs/dbfs"
	"github.com/cloudreve/Cloudreve/v4/pkg/hashid"
)

// RequestedFileID allows legacy clients to omit file_id. Explicit null or
// repeated fields must never silently become an unguarded write.
type RequestedFileID string

func (id *RequestedFileID) UnmarshalJSON(raw []byte) error {
	var value string
	if *id != "" || json.Unmarshal(raw, &value) != nil || value == "" {
		return errors.New("invalid file ID")
	}
	*id = RequestedFileID(value)
	return nil
}

// Bind checks the selected identity when resolving the authorized path.
func (id RequestedFileID) Bind(ctx context.Context, h hashid.Encoder, uri *fs.URI) (context.Context, error) {
	if id == "" {
		return ctx, nil
	}
	return dbfs.WithFileIDs(ctx, h, []*fs.URI{uri}, []string{string(id)})
}

type requestedFileIDs []string

func (ids *requestedFileIDs) UnmarshalJSON(raw []byte) error {
	var values []string
	if *ids != nil || json.Unmarshal(raw, &values) != nil || len(values) == 0 {
		return errors.New("invalid file IDs")
	}
	*ids = values
	return nil
}
