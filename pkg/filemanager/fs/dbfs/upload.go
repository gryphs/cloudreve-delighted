package dbfs

import (
	"context"
	"errors"
	"fmt"
	"math"
	"path"
	"time"

	"github.com/cloudreve/Cloudreve/v4/application/constants"
	"github.com/cloudreve/Cloudreve/v4/ent"
	"github.com/cloudreve/Cloudreve/v4/inventory"
	"github.com/cloudreve/Cloudreve/v4/inventory/types"
	"github.com/cloudreve/Cloudreve/v4/pkg/filemanager/fs"
	"github.com/cloudreve/Cloudreve/v4/pkg/hashid"
	"github.com/cloudreve/Cloudreve/v4/pkg/serializer"
	"github.com/cloudreve/Cloudreve/v4/pkg/util"
)

func (f *DBFS) PreValidateUpload(ctx context.Context, dst *fs.URI, files ...fs.PreValidateFile) error {
	// Get navigator
	navigator, err := f.getNavigator(ctx, dst, NavigatorCapabilityUploadFile, NavigatorCapabilityLockFile)
	if err != nil {
		return err
	}

	dstFile, err := f.getFileByPath(ctx, navigator, dst)
	if err != nil {
		return fmt.Errorf("failed to get destination folder: %w", err)
	}

	if dstFile.Type() != types.FileTypeFolder {
		return fmt.Errorf("destination is not a folder")
	}

	// check ownership
	if f.user.ID != dstFile.OwnerID() && !permitted(navigator, dstFile, inventory.Create) {
		return fs.ErrOwnerOnly
	}

	total := int64(0)
	for _, file := range files {
		if file.Size < 0 || file.Size > math.MaxInt64-total {
			return fs.ErrFileSizeTooBig
		}
		total += file.Size
	}

	// Get parent folder storage policy and performs validation
	policy, err := f.getPreferredPolicy(ctx, dstFile)
	if err != nil {
		return err
	}

	// validate upload request
	for _, file := range files {
		if file.OmitName {
			if err := validateFileSize(file.Size, policy); err != nil {
				return err
			}
		} else {
			if err := validateNewFile(path.Base(file.Name), file.Size, policy); err != nil {
				return err
			}
		}
	}

	// Validate available capacity
	if err := f.validateUserCapacity(ctx, total, dstFile.Owner()); err != nil {
		return err
	}

	return nil
}

func (f *DBFS) PrepareUpload(ctx context.Context, req *fs.UploadRequest, opts ...fs.Option) (*fs.UploadSession, error) {
	// Get navigator.
	requiredCaps := []NavigatorCapability{NavigatorCapabilityUploadFile, NavigatorCapabilityLockFile}
	if req.Props.EntityType != nil && *req.Props.EntityType == types.EntityTypeThumbnail {
		requiredCaps = []NavigatorCapability{NavigatorCapabilityGenerateThumb, NavigatorCapabilityLockFile}
	}
	navigator, err := f.getNavigator(ctx, req.Props.Uri, requiredCaps...)
	if err != nil {
		return nil, err
	}

	// Get most recent ancestor or target file
	ctx = context.WithValue(ctx, inventory.LoadFileEntity{}, true)
	ancestor, err := f.mutationTarget(ctx, navigator, req.Props.Uri)
	if err != nil && !ent.IsNotFound(err) {
		return nil, fmt.Errorf("failed to get ancestor: %w", err)
	}

	expected := expectedFileID(ctx, req.Props.Uri)
	if expected != 0 && (err != nil || ancestor == nil) {
		return nil, fs.ErrFileChanged
	}
	if ancestor == nil || ancestor.Owner() == nil || ancestor.Owner().ID != ancestor.OwnerID() {
		return nil, fs.ErrPathNotExist
	}
	fileExisted := ancestor.Uri(false).IsSame(req.Props.Uri, hashid.EncodeUserID(f.hasher, f.user.ID))
	right := inventory.Create
	if fileExisted || expected != 0 {
		right = inventory.Modify
	}
	_, bypass := ctx.Value(ByPassOwnerCheckCtxKey{}).(bool)
	if !bypass && ancestor.OwnerID() != f.user.ID && !permitted(navigator, ancestor, right) {
		return nil, fs.ErrOwnerOnly
	}
	if expected != 0 && (!fileExisted || ancestor.ID() != expected) {
		return nil, fs.ErrFileChanged
	}
	if ancestor.IsSymbolic() {
		return nil, ErrSymbolicFolderFound
	}

	// If file already exist, and update operation is suspended or existing file is not a file
	if fileExisted && (req.Props.EntityType == nil || ancestor.Type() != types.FileTypeFile) {
		return nil, fs.ErrFileExisted
	}

	// If file not exist, only empty entity / version entity is allowed
	if !fileExisted && (req.Props.EntityType != nil && *req.Props.EntityType != types.EntityTypeVersion) {
		return nil, fs.ErrPathNotExist
	}

	// Lock target
	lockedPath := ancestor.RootUri().JoinRaw(req.Props.Uri.PathTrimmed())
	lr := &LockByPath{lockedPath, ancestor, types.FileTypeFile, ""}
	ls, err := f.acquireByPath(ctx, time.Until(req.Props.ExpireAt), f.user, false, fs.LockApp(fs.ApplicationUpload), lr)
	defer func() { _ = f.Release(ctx, ls) }()
	ctx = fs.LockSessionToContext(ctx, ls)
	if err != nil {
		return nil, err
	}

	if expected != 0 {
		if err := f.refreshLockedFile(ctx, ancestor, expected); err != nil {
			return nil, err
		}
		if !bypass && ancestor.OwnerID() != f.user.ID && !permitted(navigator, ancestor, right) {
			return nil, fs.ErrOwnerOnly
		}
		// Check identity before the revision, and both before reserving quota.
		if err := f.checkPreviousVersion(ancestor, req.Props.PreviousVersion); err != nil {
			return nil, err
		}
	}

	// Get parent folder storage policy and performs validation
	var (
		policy *ent.StoragePolicy
	)
	if req.ImportFrom == nil {
		policy, err = f.getPreferredPolicy(ctx, ancestor)
	} else {
		policy, err = f.storagePolicyClient.GetPolicyByID(ctx, req.Props.PreferredStoragePolicy)
	}
	if err != nil {
		return nil, err
	}

	// Encryption setting
	var (
		encryptMetadata *types.EncryptMetadata
	)
	if !policy.Settings.Encryption || req.ImportFrom != nil || len(req.Props.EncryptionSupported) == 0 {
		req.Props.EncryptionSupported = nil
	} else {
		res, err := f.generateEncryptMetadata(ctx, req, policy)
		if err != nil {
			return nil, serializer.NewError(serializer.CodeInternalSetting, "Failed to generate encrypt metadata", err)
		}
		encryptMetadata = res
	}

	// validate upload request
	if err := validateNewFile(req.Props.Uri.Name(), req.Props.Size, policy); err != nil {
		return nil, err
	}

	owner := ancestor.Owner()
	capacity, err := f.Capacity(ctx, owner)
	if err != nil {
		return nil, fmt.Errorf("failed to get user capacity: %s", err)
	}
	// Only the internal relocation workflow replaces the same bytes. Reserve
	// space as usual but credit the version that will be unlinked on success.
	if policyID, _ := ctx.Value(TransferPolicy{}).(int); policyID > 0 {
		if !fileExisted || ancestor.OwnerID() != f.user.ID || ancestor.Size() != req.Props.Size ||
			req.Props.PreviousVersion == "" || req.Props.EntityType == nil || *req.Props.EntityType != types.EntityTypeVersion {
			return nil, fs.ErrStaleVersion
		}
		capacity.Total += min(req.Props.Size, math.MaxInt64-capacity.Total)
	}
	if err := f.validateUserCapacityRaw(ctx, req.Props.Size, capacity); err != nil {
		return nil, err
	}

	// Generate save path by storage policy
	isThumbnailAndPolicyNotAvailable := policy.ID != ancestor.Model.StoragePolicyFiles &&
		(req.Props.EntityType != nil && *req.Props.EntityType == types.EntityTypeThumbnail) &&
		req.ImportFrom == nil
	if req.Props.SavePath == "" || isThumbnailAndPolicyNotAvailable {
		req.Props.SavePath = generateSavePath(policy, req, f.user)
		if isThumbnailAndPolicyNotAvailable {
			req.Props.SavePath = path.Clean(util.ReplaceMagicVar(f.settingClient.ThumbEntitySuffix(ctx), fs.Separator, true, true, time.Now(), f.user.ID, req.Props.Uri.Name(), req.Props.Uri.Path(), req.Props.SavePath))
		}
	}

	// Create upload placeholder
	var (
		fileId     int
		entityId   int
		lockToken  string
		targetFile *ent.File
	)
	fc, dbTx, ctx, err := inventory.WithTx(ctx, f.fileClient)
	if err != nil {
		return nil, serializer.NewError(serializer.CodeDBError, "Failed to start transaction", err)
	}

	if err := dbTx.ReserveStorage(ctx, f.userClient, owner.ID, req.Props.Size, capacity.Total); err != nil {
		_ = inventory.Rollback(dbTx)
		if errors.Is(err, inventory.ErrInsufficientCapacity) {
			return nil, fs.ErrInsufficientCapacity
		}
		return nil, serializer.NewError(serializer.CodeDBError, "Failed to reserve storage capacity", err)
	}

	if fileExisted {
		entityType := types.EntityTypeVersion
		if req.Props.EntityType != nil {
			entityType = *req.Props.EntityType
		}
		entity, err := f.CreateEntity(ctx, ancestor, policy, entityType, req,
			WithPreviousVersion(req.Props.PreviousVersion),
			fs.WithUploadRequest(req),
			WithEncryptMetadata(encryptMetadata),
			WithRemoveStaleEntities(),
		)
		if err != nil {
			_ = inventory.Rollback(dbTx)
			return nil, fmt.Errorf("failed to create new entity: %w", err)
		}
		fileId = ancestor.ID()
		entityId = entity.ID()
		targetFile = ancestor.Model
		f.notifyFile(ctx, ancestor)
	} else {
		uploadPlaceholder, err := f.Create(ctx, req.Props.Uri, types.FileTypeFile,
			fs.WithUploadRequest(req),
			WithPreferredStoragePolicy(policy),
			WithErrorOnConflict(),
			WithAncestor(ancestor),
			WithEncryptMetadata(encryptMetadata),
		)
		if err != nil {
			_ = inventory.Rollback(dbTx)
			return nil, fmt.Errorf("failed to create upload placeholder: %w", err)
		}

		fileId = uploadPlaceholder.ID()
		targetFile = uploadPlaceholder.(*File).Model
		if len(targetFile.Edges.Entities) != 1 || targetFile.Edges.Entities[0] == nil {
			_ = inventory.Rollback(dbTx)
			return nil, fs.ErrEntityNotExist
		}
		entityId = targetFile.Edges.Entities[0].ID
	}

	if req.ImportFrom == nil {
		// If not importing, we can keep the lock
		lockToken = ls.Exclude(lr, f.user, f.hasher)

		// create metadata to record uploading entity id
		if err := fc.UpsertMetadata(ctx, targetFile, map[string]string{
			MetadataUploadSessionID: req.Props.UploadSessionID,
		}, nil); err != nil {
			_ = inventory.Rollback(dbTx)
			return nil, serializer.NewError(serializer.CodeDBError, "Failed to update upload session metadata", err)
		}
	}

	if err := inventory.CommitWithStorageDiff(ctx, dbTx, f.l, f.userClient); err != nil {
		return nil, serializer.NewError(serializer.CodeDBError, "Failed to commit file upload preparation", err)
	}

	session := &fs.UploadSession{
		Props: &fs.UploadProps{
			Uri:                 req.Props.Uri,
			Size:                req.Props.Size,
			SavePath:            req.Props.SavePath,
			LastModified:        req.Props.LastModified,
			PreviousVersion:     req.Props.PreviousVersion,
			UploadSessionID:     req.Props.UploadSessionID,
			ExpireAt:            req.Props.ExpireAt,
			EntityType:          req.Props.EntityType,
			Metadata:            req.Props.Metadata,
			ClientSideEncrypted: req.Props.ClientSideEncrypted,
		},
		FileID:         fileId,
		NewFileCreated: !fileExisted,
		Importing:      req.ImportFrom != nil,
		EntityID:       entityId,
		UID:            f.user.ID,
		Policy:         policy,
		CallbackSecret: util.RandStringRunesCrypto(32),
		LockToken:      lockToken, // Prevent lock being released.
	}

	if encryptMetadata != nil {
		session.EncryptMetadata = encryptMetadata
	}

	// TODO: frontend should create new upload session if resumed session does not exist.
	return session, nil
}

func (f *DBFS) CompleteUpload(ctx context.Context, session *fs.UploadSession) (fs.File, error) {
	// Get placeholder file
	file, err := f.Get(ctx, session.Props.Uri, WithFileEntities(), WithNotRoot(), fs.WithUploadSession(session))
	if err != nil {
		return nil, fmt.Errorf("failed to get placeholder file: %w", err)
	}

	filePrivate := file.(*File)
	var replaced *ent.Entity
	if policyID, _ := ctx.Value(TransferPolicy{}).(int); policyID > 0 {
		previous := file.PrimaryEntity()
		if previous == nil || previous.ID() == 0 || previous.Size() != session.Props.Size ||
			hashid.EncodeEntityID(f.hasher, previous.ID()) != session.Props.PreviousVersion {
			return nil, fs.ErrStaleVersion
		}
		replaced = previous.Model()
	}

	// Confirm locks on placeholder file
	if session.LockToken != "" {
		release, ls, err := f.ConfirmLock(ctx, file, file.Uri(false), session.LockToken)
		if err != nil {
			return nil, fs.ErrLockExpired.WithError(err)
		}

		release()
		ctx = fs.LockSessionToContext(ctx, ls)
	}

	// Update placeholder entity to actual desired entity
	entityType := types.EntityTypeVersion
	if session.Props.EntityType != nil {
		entityType = *session.Props.EntityType
	}

	// Check version retention policy
	owner := filePrivate.Owner()
	// Max allowed versions
	maxVersions := 1
	if entityType == types.EntityTypeVersion &&
		owner.Settings.VersionRetention &&
		(len(owner.Settings.VersionRetentionExt) == 0 || util.IsInExtensionList(owner.Settings.VersionRetentionExt, file.Name())) {
		// Retention is enabled for this file
		maxVersions = owner.Settings.VersionRetentionMax
		if maxVersions == 0 {
			// Unlimited versions
			maxVersions = math.MaxInt32
		}
	}

	// Start transaction to update file
	fc, tx, ctx, err := inventory.WithTx(ctx, f.fileClient)
	if err != nil {
		return nil, serializer.NewError(serializer.CodeDBError, "Failed to start transaction", err)
	}

	err = fc.UpgradePlaceholder(ctx, filePrivate.Model, session.Props.LastModified, session.EntityID, entityType)
	if err != nil {
		_ = inventory.Rollback(tx)
		return nil, serializer.NewError(serializer.CodeDBError, "Failed to update placeholder file", err)
	}

	// Remove metadata that are defined in upload session
	err = fc.RemoveMetadata(ctx, filePrivate.Model, MetadataUploadSessionID, ThumbDisabledKey)
	if err != nil {
		_ = inventory.Rollback(tx)
		return nil, serializer.NewError(serializer.CodeDBError, "Failed to update placeholder metadata", err)
	}

	if len(session.Props.Metadata) > 0 {
		if err := fc.UpsertMetadata(ctx, filePrivate.Model, session.Props.Metadata, nil); err != nil {
			_ = inventory.Rollback(tx)
			return nil, serializer.NewError(serializer.CodeDBError, "Failed to upsert placeholder metadata", err)
		}
	}

	var diff inventory.StorageDiff
	if replaced != nil {
		// Moving a version does not create another history entry. Unlink only
		// this file's reference so other copies and older revisions survive.
		diff, err = fc.UnlinkEntity(ctx, replaced, filePrivate.Model, owner)
	} else {
		diff, err = fc.CapEntities(ctx, filePrivate.Model, owner, maxVersions, entityType)
	}
	if err != nil {
		_ = inventory.Rollback(tx)
		return nil, serializer.NewError(serializer.CodeDBError, "Failed to update version references", err)
	}
	tx.AppendStorageDiff(diff)

	if entityType == types.EntityTypeVersion && replaced == nil {
		// If updating version entity, we need to cap all existing thumbnail entity to let it re-generate.
		diff, err = fc.CapEntities(ctx, filePrivate.Model, owner, 0, types.EntityTypeThumbnail)
		if err != nil {
			_ = inventory.Rollback(tx)
			return nil, serializer.NewError(serializer.CodeDBError, "Failed to cap thumbnail entities", err)
		}

		tx.AppendStorageDiff(diff)
	}

	if err := inventory.CommitWithStorageDiff(ctx, tx, f.l, f.userClient); err != nil {
		return nil, serializer.NewError(serializer.CodeDBError, "Failed to commit file change", err)
	}
	f.emitFileModified(ctx, filePrivate)
	if !session.NewFileCreated && entityType == types.EntityTypeVersion {
		inventory.NotifyShareSources(ctx, fc, filePrivate.ID())
	}

	// Unlock file
	if session.LockToken != "" {
		if err := f.ls.Unlock(time.Now(), session.LockToken); err != nil {
			return nil, serializer.NewError(serializer.CodeLockConflict, "Failed to unlock file", err)
		}
	}

	file, err = f.Get(ctx, session.Props.Uri, WithFileEntities(), WithNotRoot())
	if err != nil {
		return nil, fmt.Errorf("failed to get updated file: %w", err)
	}

	return file, nil
}

// A revoked link or a moved placeholder can make the original URI unusable.
// Only the server-side session may identify its placeholder for cleanup. The
// caller must still verify the lock, entity ID and upload UUID.
func (f *DBFS) uploadPlaceholderByID(ctx context.Context, session *fs.UploadSession) (*File, error) {
	model, err := f.fileClient.GetByID(context.WithValue(ctx, inventory.LoadFileEntity{}, true), session.FileID)
	if err != nil {
		return nil, err
	}
	if model.Type != int(types.FileTypeFile) || model.IsSymbolic ||
		session.Props.Uri.FileSystem() == constants.FileSystemMy && model.OwnerID != f.user.ID {
		return nil, fs.ErrStaleVersion
	}
	owner, err := f.userClient.GetByID(context.WithValue(ctx, inventory.LoadUserGroup{}, true), model.OwnerID)
	if err != nil {
		return nil, err
	}
	file := newFile(nil, model)
	base := newBaseNavigator(f.fileClient, defaultFilter, owner, f.hasher, f.settingClient.DBFS(ctx))
	root, err := base.findRoot(ctx, file)
	if err != nil {
		return nil, err
	}
	if root.Name() != inventory.RootFolderName {
		return nil, fs.ErrFileDeleted
	}
	rootURI := newMyIDUri(hashid.EncodeUserID(f.hasher, owner.ID))
	root.Path[pathIndexRoot], root.Path[pathIndexUser] = rootURI, rootURI
	root.OwnerModel, root.IsUserRoot = owner, true
	return file, nil
}

// This function will be used:
// - File still locked by uplaod session
// - File unlocked, upload session valid
// - File unlocked, upload session not valid
func (f *DBFS) CancelUploadSession(ctx context.Context, path *fs.URI, sessionID string, session *fs.UploadSession) ([]fs.Entity, *fs.IndexDiff, error) {
	// Get placeholder file
	if session != nil && (session.Props == nil || session.UID != f.user.ID || session.Props.UploadSessionID != sessionID) {
		return nil, nil, serializer.NewError(serializer.CodeNotFound, "Upload session not found", nil)
	}
	file, err := f.Get(ctx, path, WithFileEntities(), WithNotRoot())
	if session != nil && session.Props.Uri != nil && session.Props.Uri.String() == path.String() {
		revoked := err != nil && path.FileSystem() == constants.FileSystemShare
		moved := path.FileSystem() == constants.FileSystemMy && f.user.ID > 0 && (err != nil || file.ID() != session.FileID)
		if revoked || moved {
			file, err = f.uploadPlaceholderByID(ctx, session)
		}
	}
	if err != nil {
		return nil, nil, fmt.Errorf("failed to get placeholder file: %w", err)
	}

	filePrivate := file.(*File)

	// Make sure presented upload session is valid
	if session != nil && session.FileID != file.ID() {
		return nil, nil, serializer.NewError(serializer.CodeNotFound, "Upload session not found", nil)
	}

	// Confirm locks on placeholder file
	if session != nil && session.LockToken != "" {
		release, ls, err := f.ConfirmLock(ctx, file, file.Uri(false), session.LockToken)
		if err == nil {
			release()
			ctx = fs.LockSessionToContext(ctx, ls)
		}
	}

	if _, ok := ctx.Value(ByPassOwnerCheckCtxKey{}).(bool); !ok && filePrivate.OwnerID() != f.user.ID && (session == nil || session.Props.UploadSessionID != sessionID) {
		return nil, nil, fs.ErrOwnerOnly
	}

	// Lock file
	ls, err := f.acquireByPath(ctx, -1, f.user, true, fs.LockApp(fs.ApplicationUpload),
		&LockByPath{filePrivate.Uri(true), filePrivate, filePrivate.Type(), ""})
	defer func() { _ = f.Release(ctx, ls) }()
	ctx = fs.LockSessionToContext(ctx, ls)
	if err != nil {
		return nil, nil, err
	}

	// Completion may have published this same file while cancellation waited
	// for its lock. Only an entity still carrying this upload UUID is disposable.
	if err := f.refreshLockedFile(ctx, filePrivate, file.ID()); err != nil {
		return nil, nil, err
	}
	// Find placeholder entity
	var entity fs.Entity
	for _, model := range filePrivate.Model.Edges.Entities {
		e := fs.NewEntity(model)
		if sid := e.UploadSessionID(); sid != nil && sid.String() == sessionID {
			entity = e
			break
		}
	}

	if entity == nil || session != nil && entity.ID() != session.EntityID {
		return nil, nil, serializer.NewError(serializer.CodeNotFound, "Upload session not found", nil)
	}

	if session != nil && session.LockToken != "" {
		defer func() {
			if err := f.ls.Unlock(time.Now(), session.LockToken); err != nil {
				f.l.Warning("Failed to unlock file %q: %s", filePrivate.Uri(true).String(), err)
			}
		}()
	}

	// The upload lock and matching session authorize cleanup of exactly this
	// placeholder. A contributor need not have delete rights to other files.
	if len(filePrivate.Model.Edges.Entities) == 1 && filePrivate.Type() == types.FileTypeFile &&
		(session == nil || session.NewFileCreated) {
		entities, ids, err := f.deleteFiles(ctx, []*File{filePrivate}, nil, nil)
		if err != nil {
			return nil, nil, err
		}
		f.emitFileDeleted(ctx, filePrivate)
		return entities, &fs.IndexDiff{IndexToDelete: ids}, nil
	}

	// Delete place holder entity
	storageDiff, err := f.deleteEntity(ctx, filePrivate, entity.ID())
	if err != nil {
		return nil, nil, fmt.Errorf("failed to delete placeholder entity: %w", err)
	}

	if err := f.userClient.ApplyStorageDiff(ctx, storageDiff); err != nil {
		return nil, nil, fmt.Errorf("failed to apply storage diff: %w", err)
	}

	return nil, nil, nil
}
