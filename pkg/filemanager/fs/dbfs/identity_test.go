package dbfs

import (
	"context"
	"testing"
	"time"

	"github.com/cloudreve/Cloudreve/v4/ent"
	"github.com/cloudreve/Cloudreve/v4/ent/file"
	"github.com/cloudreve/Cloudreve/v4/inventory"
	"github.com/cloudreve/Cloudreve/v4/inventory/types"
	"github.com/cloudreve/Cloudreve/v4/pkg/cache"
	"github.com/cloudreve/Cloudreve/v4/pkg/filemanager/fs"
	"github.com/cloudreve/Cloudreve/v4/pkg/filemanager/lock"
	"github.com/cloudreve/Cloudreve/v4/pkg/hashid"
	"github.com/cloudreve/Cloudreve/v4/pkg/serializer"
	"github.com/gofrs/uuid"
	"github.com/stretchr/testify/require"
)

type identityFixture struct {
	*recoveryFixture
	original, replacement *ent.File
	old, current          *ent.Entity
	uri                   *fs.URI
}

// A real copy shares both entity IDs. Neither the previous version nor the
// existence of an old entity is proof of the identity of the selected file.
func newIdentityFixture(t *testing.T) *identityFixture {
	t.Helper()
	ctx := t.Context()
	f := newRecoveryFixture(t)
	db := f.db
	policy := db.StoragePolicy.Create().SetName("local").SetType(string(types.PolicyTypeLocal)).
		SetDirNameRule("uploads").SetFileNameRule("{originname}").SetSettings(&types.PolicySetting{}).SaveX(ctx)
	db.Group.UpdateOne(f.user.Edges.Group).SetStoragePolicyID(policy.ID).SetMaxStorage(1000).ExecX(ctx)
	db.User.UpdateOne(f.user).SetStorage(26).SetSettings(&types.UserSetting{VersionRetention: true}).ExecX(ctx)
	f.storagePolicyClient = inventory.NewStoragePolicyClient(db, cache.NewMemoStore("", f.l))
	makeEntity := func(name string, size int64) *ent.Entity {
		return db.Entity.Create().SetType(int(types.EntityTypeVersion)).SetSource(name).SetSize(size).
			SetReferenceCount(1).SetStoragePolicyID(policy.ID).SetUserID(f.user.ID).SaveX(ctx)
	}
	old, current := makeEntity("previous", 6), makeEntity("current", 7)
	temp := f.create(ctx, f.root, "temporary", types.FileTypeFolder)
	doc := db.File.Create().SetName("draft.txt").SetOwner(f.user).SetParent(f.root).SetType(int(types.FileTypeFile)).
		SetSize(current.Size).SetStoragePolicyFiles(policy.ID).SetPrimaryEntity(current.ID).AddEntities(old, current).SaveX(ctx)
	src := db.File.Query().Where(file.ID(doc.ID)).WithMetadata().WithEntities().OnlyX(ctx)
	copied, _, err := f.fileClient.Copy(ctx, &inventory.CopyParameter{Files: []*ent.File{src}, DstMap: map[int][]*ent.File{f.root.ID: {temp}}})
	require.NoError(t, err)
	original := db.File.UpdateOne(doc).SetName("renamed.txt").SaveX(ctx)
	replacement := db.File.UpdateOne(copied[doc.ID][0]).SetParent(f.root).SaveX(ctx)
	require.NotEqual(t, original.ID, replacement.ID)
	require.Equal(t, current.ID, replacement.PrimaryEntity)
	require.Equal(t, 2, replacement.QueryEntities().CountX(ctx))
	return &identityFixture{recoveryFixture: f, original: original, replacement: replacement, old: old, current: current, uri: newMyUri().Join(doc.Name)}
}

func (f *identityFixture) bind(t *testing.T, p *fs.URI, id int) context.Context {
	t.Helper()
	ctx := context.WithValue(t.Context(), inventory.UserCtx{}, f.user)
	ctx, err := WithFileIDs(ctx, f.hasher, []*fs.URI{p}, []string{hashid.EncodeFileID(f.hasher, id)})
	require.NoError(t, err)
	return ctx
}

func (f *identityFixture) request(p *fs.URI, previous string) *fs.UploadRequest {
	version := types.EntityTypeVersion
	return &fs.UploadRequest{Props: &fs.UploadProps{Uri: p, Size: 9, EntityType: &version, PreviousVersion: previous,
		UploadSessionID: uuid.Must(uuid.NewV4()).String(), SavePath: "new", ExpireAt: time.Now().Add(time.Hour)}}
}

func TestIdentityContentAndVersionsRejectSharedEntitySubstitute(t *testing.T) {
	f := newIdentityFixture(t)
	ctx := f.bind(t, f.uri, f.original.ID)
	previous := hashid.EncodeEntityID(f.hasher, f.current.ID)
	for _, remove := range []bool{false, true} {
		_, err := f.VersionControl(ctx, f.uri, f.old.ID, remove)
		require.ErrorIs(t, err, fs.ErrFileChanged)
	}
	for _, version := range []string{"", previous} {
		_, err := f.PrepareUpload(ctx, f.request(f.uri, version))
		require.ErrorIs(t, err, fs.ErrFileChanged)
	}
	valid := f.bind(t, f.uri, f.replacement.ID)
	_, err := f.PrepareUpload(valid, f.request(f.uri, hashid.EncodeEntityID(f.hasher, f.old.ID)))
	require.ErrorIs(t, err, fs.ErrStaleVersion)
	require.Equal(t, serializer.CodeStaleVersion, serializer.Err(valid, err).Code)
	require.Equal(t, 2, f.db.Entity.Query().CountX(ctx))
	require.Equal(t, 2, f.db.Entity.GetX(ctx, f.old.ID).ReferenceCount)
	require.Zero(t, f.db.Metadata.Query().CountX(ctx))
	require.EqualValues(t, 26, f.db.User.GetX(ctx, f.user.ID).Storage)
	require.True(t, f.db.File.GetX(ctx, f.replacement.ID).UpdatedAt.Equal(f.replacement.UpdatedAt))

	_, err = f.VersionControl(valid, f.uri, f.old.ID, false)
	require.NoError(t, err)
	require.Equal(t, f.old.ID, f.db.File.GetX(ctx, f.replacement.ID).PrimaryEntity)
	_, err = f.VersionControl(valid, f.uri, f.current.ID, true)
	require.NoError(t, err)
	require.Equal(t, 1, f.replacement.QueryEntities().CountX(ctx))
	require.Equal(t, 2, f.original.QueryEntities().CountX(ctx))
	require.Equal(t, f.current.ID, f.db.File.GetX(ctx, f.original.ID).PrimaryEntity)
	require.EqualValues(t, 19, f.db.User.GetX(ctx, f.user.ID).Storage)
}

func TestIdentityMissingTargetNeverCreatesFile(t *testing.T) {
	f := newIdentityFixture(t)
	missing := newMyUri().Join("missing", "draft.txt")
	ctx := f.bind(t, missing, f.original.ID)
	before := f.db.File.Query().CountX(ctx)
	_, err := f.PrepareUpload(ctx, f.request(missing, ""))
	require.Equal(t, serializer.CodeConflict, serializer.Err(ctx, err).Code)
	_, err = f.VersionControl(ctx, missing, f.old.ID, true)
	require.Equal(t, serializer.CodeConflict, serializer.Err(ctx, err).Code)
	require.Equal(t, before, f.db.File.Query().CountX(ctx))
	require.EqualValues(t, 26, f.db.User.GetX(ctx, f.user.ID).Storage)
	require.Zero(t, f.db.Metadata.Query().CountX(ctx))
}

func TestIdentityMatchingUploadPreservesHistory(t *testing.T) {
	f := newIdentityFixture(t)
	ctx := f.bind(t, f.uri, f.replacement.ID)
	session, err := f.PrepareUpload(ctx, f.request(f.uri, hashid.EncodeEntityID(f.hasher, f.current.ID)))
	require.NoError(t, err)
	require.False(t, session.NewFileCreated)
	require.Equal(t, f.replacement.ID, session.FileID)
	updated, err := f.CompleteUpload(ctx, session)
	require.NoError(t, err)
	require.Equal(t, session.FileID, updated.ID())
	require.Equal(t, session.EntityID, f.db.File.GetX(ctx, f.replacement.ID).PrimaryEntity)
	require.Equal(t, 3, f.replacement.QueryEntities().CountX(ctx))
	require.Equal(t, 2, f.original.QueryEntities().CountX(ctx))
	require.EqualValues(t, 35, f.db.User.GetX(ctx, f.user.ID).Storage)
}

func TestIdentityDeleteBatchesIsolateChangedItems(t *testing.T) {
	for _, hard := range []bool{false, true} {
		t.Run(map[bool]string{false: "trash", true: "permanent"}[hard], func(t *testing.T) {
			f := newIdentityFixture(t)
			valid := newMyUri().Join(f.original.Name)
			missing := newMyUri().Join("missing")
			uris := []*fs.URI{f.uri, valid, missing, valid}
			id := hashid.EncodeFileID(f.hasher, f.original.ID)
			ctx, err := WithFileIDs(t.Context(), f.hasher, uris, []string{id, id, id, id})
			require.NoError(t, err)
			var received []int
			ctx = WithTrashReceipt(ctx, func(id int, path string) { received = append(received, id) })
			if hard {
				_, _, err = f.Delete(ctx, uris, fs.WithUnlinkOnly(true))
			} else {
				err = f.SoftDelete(ctx, uris...)
			}
			require.Error(t, err)
			res := serializer.Err(ctx, err)
			require.Equal(t, serializer.CodeBatchOperationNotFullyCompleted, res.Code)
			failures := res.AggregatedError.(map[string]serializer.Response)
			require.Len(t, failures, 2)
			require.Equal(t, serializer.CodeConflict, failures[f.uri.String()].Code)
			require.Equal(t, serializer.CodeConflict, failures[missing.String()].Code)
			unchanged := f.db.File.GetX(ctx, f.replacement.ID)
			require.True(t, unchanged.UpdatedAt.Equal(f.replacement.UpdatedAt))
			require.Equal(t, f.root.ID, unchanged.FileChildren)
			require.Equal(t, 2, unchanged.QueryEntities().CountX(ctx))
			require.Zero(t, unchanged.QueryMetadata().CountX(ctx))
			if hard {
				require.Empty(t, received)
				_, err = f.db.File.Get(ctx, f.original.ID)
				require.True(t, ent.IsNotFound(err))
				require.EqualValues(t, 13, f.db.User.GetX(ctx, f.user.ID).Storage)
				require.Equal(t, 1, f.db.Entity.GetX(ctx, f.current.ID).ReferenceCount)
			} else {
				require.Equal(t, []int{f.original.ID}, received)
				require.Zero(t, f.db.File.GetX(ctx, f.original.ID).FileChildren)
				require.EqualValues(t, 26, f.db.User.GetX(ctx, f.user.ID).Storage)
			}
		})
	}
}

func TestIdentityConflictingOrInvalidBindings(t *testing.T) {
	f := newIdentityFixture(t)
	ctx := context.WithValue(t.Context(), inventory.UserCtx{}, f.user)
	id := hashid.EncodeFileID(f.hasher, f.original.ID)
	other := hashid.EncodeFileID(f.hasher, f.replacement.ID)
	alias := newMyIDUri(hashid.EncodeUserID(f.hasher, f.user.ID)).Join(f.uri.Name())
	for _, ids := range [][]string{{}, {id}, {id, ""}, {id, "bad"}, {id, hashid.EncodeEntityID(f.hasher, 1)}, {id, other}, {id, id, id}} {
		_, err := WithFileIDs(ctx, f.hasher, []*fs.URI{f.uri, alias}, ids)
		require.Error(t, err)
		require.Equal(t, serializer.CodeParamErr, serializer.Err(ctx, err).Code)
	}
	same, err := WithFileIDs(ctx, f.hasher, []*fs.URI{f.uri, alias}, []string{id, id})
	require.NoError(t, err)
	require.Equal(t, f.original.ID, expectedFileID(same, f.uri))
	legacy, err := WithFileIDs(ctx, f.hasher, []*fs.URI{f.uri}, nil)
	require.NoError(t, err)
	require.Zero(t, expectedFileID(legacy, f.uri))
}

type beforeIdentityLock struct {
	lock.LockSystem
	before func()
}

func (l *beforeIdentityLock) Create(now time.Time, details ...lock.LockDetails) ([]string, error) {
	if l.before != nil {
		l.before()
		l.before = nil
	}
	return l.LockSystem.Create(now, details...)
}

func TestIdentityRefreshesRevisionAndPathAfterLock(t *testing.T) {
	f := newIdentityFixture(t)
	ctx := f.bind(t, f.uri, f.replacement.ID)
	f.ls = &beforeIdentityLock{LockSystem: f.ls, before: func() {
		f.db.File.UpdateOne(f.replacement).SetPrimaryEntity(f.old.ID).SetSize(f.old.Size).ExecX(ctx)
	}}
	_, err := f.PrepareUpload(ctx, f.request(f.uri, hashid.EncodeEntityID(f.hasher, f.current.ID)))
	require.ErrorIs(t, err, fs.ErrStaleVersion)
	require.EqualValues(t, 26, f.db.User.GetX(ctx, f.user.ID).Storage)
	f.ls = &beforeIdentityLock{LockSystem: f.ls, before: func() {
		f.db.File.UpdateOne(f.replacement).SetName("moved.txt").ExecX(ctx)
		f.db.File.UpdateOne(f.original).SetName(f.uri.Name()).ExecX(ctx)
	}}
	_, err = f.VersionControl(ctx, f.uri, f.current.ID, true)
	require.Error(t, err)
	require.Equal(t, serializer.CodeConflict, serializer.Err(ctx, err).Code)
	require.Equal(t, 2, f.replacement.QueryEntities().CountX(ctx))
	require.Equal(t, 2, f.original.QueryEntities().CountX(ctx))
}

func TestIdentitySharedAndPersonalDeleteAuthorizeBeforeDeduplication(t *testing.T) {
	for _, first := range []string{"shared", "personal", "denied"} {
		t.Run(first, func(t *testing.T) {
			f := newRecoveryFixture(t)
			ctx := context.WithValue(t.Context(), inventory.UserCtx{}, f.user)
			dir := f.create(ctx, f.root, "folder", types.FileTypeFolder)
			doc := f.create(ctx, dir, "doc", types.FileTypeFile)
			link, err := f.shareClient.Upsert(ctx, &inventory.CreateShareParams{FileID: dir.ID, OwnerID: f.user.ID, Password: "key",
				Props: &types.ShareProps{Access: types.AccessRules{"everyone": inventory.View | inventory.Remove}}})
			require.NoError(t, err)
			password := "key"
			if first == "denied" {
				password = "invalid"
			}
			root, err := fs.NewUriFromString(fs.NewShareUri(hashid.EncodeShareID(f.hasher, link.ID), password))
			require.NoError(t, err)
			paths := []*fs.URI{root.Join(doc.Name), newMyUri().Join(dir.Name, doc.Name)}
			if first == "personal" {
				paths[0], paths[1] = paths[1], paths[0]
			}
			encoded := hashid.EncodeFileID(f.hasher, doc.ID)
			ctx, err = WithFileIDs(ctx, f.hasher, paths, []string{encoded, encoded})
			require.NoError(t, err)
			var received []int
			ctx = WithTrashReceipt(ctx, func(id int, path string) { received = append(received, id) })
			err = f.SoftDelete(ctx, paths...)
			if first == "denied" {
				require.Error(t, err)
				require.Equal(t, serializer.CodeBatchOperationNotFullyCompleted, serializer.Err(ctx, err).Code)
			} else {
				require.NoError(t, err)
			}
			if first == "shared" {
				require.Empty(t, received)
			} else {
				require.Equal(t, []int{doc.ID}, received)
			}
			require.Zero(t, f.db.File.GetX(ctx, doc.ID).FileChildren)
		})
	}
}

func TestIdentitySharedEditorUsesExistingPermissionsAndOwnerQuota(t *testing.T) {
	for _, anonymous := range []bool{false, true} {
		t.Run(map[bool]string{true: "guest", false: "member"}[anonymous], func(t *testing.T) {
			f := newIdentityFixture(t)
			actor := f.other
			if anonymous {
				actor = &ent.User{}
				actor.SetGroup(f.user.Edges.Group)
			}
			ctx := context.WithValue(t.Context(), inventory.UserCtx{}, actor)
			dir := f.create(ctx, f.root, "folder", types.FileTypeFolder)
			f.db.File.UpdateOne(f.replacement).SetParent(dir).ExecX(ctx)
			link, err := f.shareClient.Upsert(ctx, &inventory.CreateShareParams{FileID: dir.ID, OwnerID: f.user.ID,
				Props: &types.ShareProps{Access: types.AccessRules{"everyone": inventory.View | inventory.Modify, "guest": inventory.View | inventory.Modify}}})
			require.NoError(t, err)
			root, err := fs.NewUriFromString(fs.NewShareUri(hashid.EncodeShareID(f.hasher, link.ID), ""))
			require.NoError(t, err)
			p := root.Join(f.replacement.Name)
			bind := func(id int) context.Context {
				guarded, err := WithFileIDs(ctx, f.hasher, []*fs.URI{p}, []string{hashid.EncodeFileID(f.hasher, id)})
				require.NoError(t, err)
				return guarded
			}
			editor := f.session(t, actor)
			editor.storagePolicyClient = f.storagePolicyClient
			_, err = editor.PrepareUpload(bind(f.original.ID), f.request(p, ""))
			require.ErrorIs(t, err, fs.ErrFileChanged)

			guarded := bind(f.replacement.ID)
			_, err = editor.VersionControl(guarded, p, f.old.ID, true)
			require.Error(t, err)
			_, err = editor.PrepareUpload(guarded, f.request(p, hashid.EncodeEntityID(f.hasher, f.old.ID)))
			require.ErrorIs(t, err, fs.ErrStaleVersion)
			require.EqualValues(t, 26, f.db.User.GetX(ctx, f.user.ID).Storage)

			session, err := editor.PrepareUpload(guarded, f.request(p, hashid.EncodeEntityID(f.hasher, f.current.ID)))
			require.NoError(t, err)
			updated, err := editor.CompleteUpload(guarded, session)
			require.NoError(t, err)
			require.Equal(t, f.replacement.ID, updated.ID())
			require.Equal(t, 3, f.replacement.QueryEntities().CountX(ctx))
			require.EqualValues(t, 35, f.db.User.GetX(ctx, f.user.ID).Storage)
			require.Zero(t, f.db.User.GetX(ctx, f.other.ID).Storage)
		})
	}
}

func TestIdentityCreateOnlyConflictsAndChargesOneConcurrentWinner(t *testing.T) {
	f := newIdentityFixture(t)
	ctx := context.WithValue(t.Context(), inventory.UserCtx{}, f.user)
	request := func(uri *fs.URI) *fs.UploadRequest {
		req := f.request(uri, "")
		req.Props.EntityType = nil // manager.Update with fs.WithNoEntityType
		req.Mode = fs.ModeNone
		return req
	}
	for _, uri := range []*fs.URI{f.uri, newMyUri().Join(f.original.Name)} {
		_, err := f.PrepareUpload(ctx, request(uri))
		require.ErrorIs(t, err, fs.ErrFileExisted)
	}
	require.EqualValues(t, 26, f.db.User.GetX(ctx, f.user.ID).Storage)

	type outcome struct {
		session *fs.UploadSession
		err     error
	}
	start := make(chan struct{})
	done := make(chan outcome, 2)
	for range 2 {
		writer := f.session(t, f.user)
		writer.storagePolicyClient = f.storagePolicyClient
		go func() {
			req := request(newMyUri().Join("save-as.txt"))
			<-start
			session, err := writer.PrepareUpload(ctx, req)
			if err == nil {
				_, err = writer.CompleteUpload(ctx, session)
			}
			done <- outcome{session, err}
		}()
	}
	close(start)
	var winners []*fs.UploadSession
	for range 2 {
		res := <-done
		if res.err == nil {
			winners = append(winners, res.session)
		} else {
			require.Nil(t, res.session, res.err)
			require.Contains(t, []int{serializer.CodeObjectExist, serializer.CodeLockConflict}, serializer.Err(ctx, res.err).Code)
		}
	}
	require.Len(t, winners, 1)
	require.True(t, winners[0].NewFileCreated)
	row := f.db.File.Query().Where(file.Name("save-as.txt")).OnlyX(ctx)
	require.Equal(t, winners[0].FileID, row.ID)
	require.Equal(t, winners[0].EntityID, row.PrimaryEntity)
	require.Equal(t, 1, row.QueryEntities().CountX(ctx))
	require.Equal(t, 3, f.db.Entity.Query().CountX(ctx))
	require.EqualValues(t, 35, f.db.User.GetX(ctx, f.user.ID).Storage)
	for _, prior := range []*ent.File{f.original, f.replacement} {
		require.Equal(t, f.current.ID, f.db.File.GetX(ctx, prior.ID).PrimaryEntity)
		require.Equal(t, 2, prior.QueryEntities().CountX(ctx))
	}
}

func TestIdentityCreateOnlyNameClaimedBeforeLock(t *testing.T) {
	f := newIdentityFixture(t)
	ctx := context.WithValue(t.Context(), inventory.UserCtx{}, f.user)
	dst := newMyUri().Join("saved.txt")
	f.ls = &beforeIdentityLock{LockSystem: f.ls, before: func() {
		f.db.File.UpdateOne(f.original).SetName(dst.Name()).ExecX(ctx)
	}}
	req := f.request(dst, "")
	req.Props.EntityType = nil
	_, err := f.PrepareUpload(ctx, req)
	require.Error(t, err)
	require.Equal(t, serializer.CodeObjectExist, serializer.Err(ctx, err).Code, err)
	require.Equal(t, f.original.ID, f.db.File.Query().Where(file.Name(dst.Name())).OnlyX(ctx).ID)
	require.Equal(t, 2, f.original.QueryEntities().CountX(ctx))
	require.Equal(t, 2, f.db.Entity.Query().CountX(ctx))
	require.EqualValues(t, 26, f.db.User.GetX(ctx, f.user.ID).Storage)
}

func TestIdentityCleanupOnlyDeletesItsOwnPlaceholder(t *testing.T) {
	f := newIdentityFixture(t)
	ctx := context.WithValue(t.Context(), inventory.UserCtx{}, f.user)
	dst := newMyUri().Join("failed-save.txt")
	req := f.request(dst, "")
	req.Props.EntityType = nil
	session, err := f.PrepareUpload(ctx, req)
	require.NoError(t, err)
	require.NotEmpty(t, session.LockToken)
	require.EqualValues(t, 35, f.db.User.GetX(ctx, f.user.ID).Storage)

	cancel := func(s *fs.UploadSession) error {
		_, _, err := f.CancelUploadSession(ctx, dst, s.Props.UploadSessionID, s)
		return err
	}
	other := *session
	other.EntityID = f.current.ID
	require.Error(t, cancel(&other))
	require.EqualValues(t, 35, f.db.User.GetX(ctx, f.user.ID).Storage)
	require.NoError(t, cancel(session))
	require.False(t, f.db.File.Query().Where(file.ID(session.FileID)).ExistX(ctx))
	require.EqualValues(t, 26, f.db.User.GetX(ctx, f.user.ID).Storage)

	// A repeated failure callback must not remove a later occupant of this name.
	f.db.File.UpdateOne(f.original).SetName(dst.Name()).ExecX(ctx)
	require.Error(t, cancel(session))
	require.Equal(t, f.original.ID, f.db.File.Query().Where(file.Name(dst.Name())).OnlyX(ctx).ID)
	require.Equal(t, 2, f.original.QueryEntities().CountX(ctx))
	require.EqualValues(t, 26, f.db.User.GetX(ctx, f.user.ID).Storage)

	// A failed edit only removes the unpublished revision, not the original file.
	guarded := f.bind(t, f.uri, f.replacement.ID)
	edit, err := f.PrepareUpload(guarded, f.request(f.uri, ""))
	require.NoError(t, err)
	require.EqualValues(t, 35, f.db.User.GetX(ctx, f.user.ID).Storage)
	_, _, err = f.CancelUploadSession(guarded, f.uri, edit.Props.UploadSessionID, edit)
	require.NoError(t, err)
	require.Equal(t, f.current.ID, f.db.File.GetX(ctx, f.replacement.ID).PrimaryEntity)
	require.Equal(t, 2, f.replacement.QueryEntities().CountX(ctx))
	require.EqualValues(t, 26, f.db.User.GetX(ctx, f.user.ID).Storage)
}

func TestIdentityCleanupRechecksUploadUUIDUnderLock(t *testing.T) {
	f := newIdentityFixture(t)
	ctx := context.WithValue(t.Context(), inventory.UserCtx{}, f.user)
	dst := newMyUri().Join("published.txt")
	req := f.request(dst, "")
	req.Props.EntityType = nil
	session, err := f.PrepareUpload(ctx, req)
	require.NoError(t, err)
	// Model successful publication after the cancellation read the original
	// placeholder but before it could acquire the lock.
	f.ls = &beforeIdentityLock{LockSystem: f.ls, before: func() {
		f.db.Entity.UpdateOneID(session.EntityID).ClearUploadSessionID().ExecX(ctx)
		f.db.File.UpdateOneID(session.FileID).SetPrimaryEntity(session.EntityID).SetSize(req.Props.Size).ExecX(ctx)
	}}
	_, _, err = f.CancelUploadSession(ctx, dst, session.Props.UploadSessionID, session)
	require.Error(t, err)
	require.Equal(t, serializer.CodeNotFound, serializer.Err(ctx, err).Code)
	require.Equal(t, session.EntityID, f.db.File.GetX(ctx, session.FileID).PrimaryEntity)
	require.EqualValues(t, 35, f.db.User.GetX(ctx, f.user.ID).Storage)
}

func TestIdentityCleanupOfMovedReservationKeepsReplacementAndReleasesOriginalLock(t *testing.T) {
	for _, reused := range []bool{false, true} {
		t.Run(map[bool]string{true: "reused", false: "missing"}[reused], func(t *testing.T) {
			f := newIdentityFixture(t)
			ctx := context.WithValue(t.Context(), inventory.UserCtx{}, f.user)
			dst := newMyUri().Join("failed-save.txt")
			req := f.request(dst, "")
			req.Props.EntityType = nil
			session, err := f.PrepareUpload(ctx, req)
			require.NoError(t, err)
			f.db.File.UpdateOneID(session.FileID).SetName("moved-placeholder").ExecX(ctx)
			if reused {
				f.db.File.UpdateOne(f.original).SetName(dst.Name()).ExecX(ctx)
			}
			_, _, err = f.CancelUploadSession(ctx, dst, session.Props.UploadSessionID, session)
			require.NoError(t, err)
			require.False(t, f.db.File.Query().Where(file.ID(session.FileID)).ExistX(ctx))
			require.Equal(t, f.current.ID, f.db.File.GetX(ctx, f.original.ID).PrimaryEntity)
			require.Equal(t, 2, f.original.QueryEntities().CountX(ctx))
			require.EqualValues(t, 26, f.db.User.GetX(ctx, f.user.ID).Storage)
			require.ErrorIs(t, f.Unlock(ctx, session.LockToken), lock.ErrNoSuchLock)
		})
	}
}
