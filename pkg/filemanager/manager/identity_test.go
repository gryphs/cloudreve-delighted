package manager

import (
	"context"
	"testing"

	"github.com/cloudreve/Cloudreve/v4/ent"
	"github.com/cloudreve/Cloudreve/v4/pkg/filemanager/fs"
	"github.com/cloudreve/Cloudreve/v4/pkg/logging"
	"github.com/stretchr/testify/require"
)

type failedUploadFS struct {
	fs.FileSystem // A fallback to Delete or VersionControl must fail.
	seen          []*fs.UploadSession
	events        []string
}

func (f *failedUploadFS) CancelUploadSession(ctx context.Context, path *fs.URI, id string, session *fs.UploadSession) ([]fs.Entity, *fs.IndexDiff, error) {
	if ctx.Err() == nil && path == session.Props.Uri && id == session.Props.UploadSessionID {
		f.seen = append(f.seen, session)
	}
	f.events = append(f.events, "cancel")
	return nil, nil, fs.ErrFileChanged
}

func (f *failedUploadFS) Unlock(ctx context.Context, tokens ...string) error {
	f.events = append(f.events, tokens...)
	return ctx.Err()
}

func TestIdentityUploadFailureUsesOriginalSessionWithoutPathFallback(t *testing.T) {
	backend := &failedUploadFS{}
	m := &manager{fs: backend, user: &ent.User{ID: 1}, l: logging.NewConsoleLogger(logging.LevelError)}
	p, err := fs.NewUriFromString("cloudreve://my/file")
	require.NoError(t, err)
	ctx, cancel := context.WithCancel(t.Context())
	cancel()
	for i, create := range []bool{false, true} {
		s := &fs.UploadSession{UID: 1, FileID: 2, EntityID: 3, LockToken: "lock", NewFileCreated: create,
			Props: &fs.UploadProps{Uri: p, UploadSessionID: "original"}}
		m.OnUploadFailed(ctx, s)
		require.Len(t, backend.seen, i+1)
		require.Same(t, s, backend.seen[i])
	}
	require.Equal(t, []string{"cancel", "lock", "cancel", "lock"}, backend.events)
	backend.events = nil
	m.OnUploadFailed(ctx, &fs.UploadSession{UID: 1, LockToken: "import", Importing: true, Props: &fs.UploadProps{Uri: p}})
	m.OnUploadFailed(ctx, &fs.UploadSession{UID: 1, LockToken: "no-uri", Props: &fs.UploadProps{}})
	m.OnUploadFailed(ctx, &fs.UploadSession{UID: 1, LockToken: "no-props"})
	m.OnUploadFailed(ctx, &fs.UploadSession{UID: 2, LockToken: "foreign"})
	require.Equal(t, []string{"import", "no-uri", "no-props"}, backend.events)
}
