package dbfs

import (
	"context"
	"fmt"
	"slices"
	"strconv"
	"strings"

	"github.com/cloudreve/Cloudreve/v4/application/constants"
	"github.com/cloudreve/Cloudreve/v4/ent"
	"github.com/cloudreve/Cloudreve/v4/inventory"
	"github.com/cloudreve/Cloudreve/v4/inventory/types"
	"github.com/cloudreve/Cloudreve/v4/pkg/boolset"
	"github.com/cloudreve/Cloudreve/v4/pkg/cache"
	"github.com/cloudreve/Cloudreve/v4/pkg/filemanager/fs"
	"github.com/cloudreve/Cloudreve/v4/pkg/hashid"
	"github.com/cloudreve/Cloudreve/v4/pkg/serializer"
	"github.com/cloudreve/Cloudreve/v4/pkg/setting"
	"github.com/samber/lo"
)

var (
	ErrFsNotInitialized = fmt.Errorf("fs not initialized")
	ErrPermissionDenied = serializer.NewError(serializer.CodeNoPermissionErr, "Permission denied", nil)

	ErrShareIncorrectPassword  = serializer.NewError(serializer.CodeIncorrectPassword, "Incorrect share password", nil)
	ErrFileCountLimitedReached = serializer.NewError(serializer.CodeFileCountLimitedReached, "Walked file count reached limit", nil)
	ErrSymbolicFolderFound     = serializer.NewError(serializer.CodeNoPermissionErr, "Symbolic folder cannot be walked into", nil)
	ErrLoginRequired           = serializer.NewError(serializer.CodeCheckLogin, "Login required", nil)

	fullOrderByOption          = []string{"name", "size", "updated_at", "created_at"}
	searchLimitedOrderByOption = []string{"created_at"}
	fullOrderDirectionOption   = []string{"asc", "desc"}
)

type (
	// Navigator is a navigator for database file system.
	Navigator interface {
		Recycle()
		// To returns the file by path. If given path is not exist, returns ErrFileNotFound and most-recent ancestor.
		To(ctx context.Context, path *fs.URI) (*File, error)
		// Children returns the children of the parent file.
		Children(ctx context.Context, parent *File, args *ListArgs) (*ListResult, error)
		// Capabilities returns the capabilities of the navigator.
		Capabilities(isSearching bool) *fs.NavigatorProps
		// Walk walks the file tree until limit is reached.
		Walk(ctx context.Context, levelFiles []*File, limit, depth int, f WalkFunc) error
		// PersistState tells navigator to persist the state of the navigator before recycle.
		PersistState(kv cache.Driver, key string)
		// RestoreState restores the state of the navigator.
		RestoreState(s State) error
		// FollowTx let the navigator inherit the transaction. Return a function to reset back to previous DB client.
		FollowTx(ctx context.Context) (func(), error)
		// ExecuteHook performs custom operations before or after certain actions.
		ExecuteHook(ctx context.Context, hookType fs.HookType, file *File) error
		// GetView returns the view setting of the given file.
		GetView(ctx context.Context, file *File) *types.ExplorerView
	}

	State interface{}

	NavigatorCapability int
	ListArgs            struct {
		Page             *inventory.PaginationArgs
		Search           *inventory.SearchFileParameters
		SharedWithMe     bool
		StreamCallback   func([]*File)
		restrictedSearch bool
	}
	// ListResult is the result of a list operation.
	ListResult struct {
		Files                 []*File
		MixedType             bool
		Pagination            *inventory.PaginationResults
		RecursionLimitReached bool
		SingleFileView        bool
	}
	WalkFunc func([]*File, int) error
)

const (
	NavigatorCapabilityCreateFile NavigatorCapability = iota
	NavigatorCapabilityRenameFile
	NavigatorCapability_CommunityPlacehodler1
	NavigatorCapability_CommunityPlacehodler2
	NavigatorCapability_CommunityPlacehodler3
	NavigatorCapability_CommunityPlacehodler4
	NavigatorCapabilityUploadFile
	NavigatorCapabilityDownloadFile
	NavigatorCapabilityUpdateMetadata
	NavigatorCapabilityListChildren
	NavigatorCapabilityGenerateThumb
	NavigatorCapability_CommunityPlacehodler5
	NavigatorCapability_CommunityPlacehodler6
	NavigatorCapability_CommunityPlacehodler7
	NavigatorCapabilityDeleteFile
	NavigatorCapabilityLockFile
	NavigatorCapabilitySoftDelete
	NavigatorCapabilityRestore
	NavigatorCapabilityShare
	NavigatorCapabilityInfo
	NavigatorCapabilityVersionControl
	NavigatorCapability_CommunityPlacehodler8
	NavigatorCapability_CommunityPlacehodler9
	NavigatorCapabilityEnterFolder
	NavigatorCapabilityModifyProps
	NavigatorCapabilityComment

	searchTokenSeparator = "|"
)

func init() {
	boolset.Sets(map[NavigatorCapability]bool{
		NavigatorCapabilityCreateFile:     true,
		NavigatorCapabilityRenameFile:     true,
		NavigatorCapabilityUploadFile:     true,
		NavigatorCapabilityDownloadFile:   true,
		NavigatorCapabilityUpdateMetadata: true,
		NavigatorCapabilityListChildren:   true,
		NavigatorCapabilityGenerateThumb:  true,
		NavigatorCapabilityDeleteFile:     true,
		NavigatorCapabilityLockFile:       true,
		NavigatorCapabilitySoftDelete:     true,
		NavigatorCapabilityShare:          true,
		NavigatorCapabilityInfo:           true,
		NavigatorCapabilityVersionControl: true,
		NavigatorCapabilityEnterFolder:    true,
		NavigatorCapabilityModifyProps:    true,
		NavigatorCapabilityComment:        true,
	}, myNavigatorCapability)
	boolset.Sets(map[NavigatorCapability]bool{
		NavigatorCapabilityDownloadFile:   true,
		NavigatorCapabilityListChildren:   true,
		NavigatorCapabilityGenerateThumb:  true,
		NavigatorCapabilityLockFile:       true,
		NavigatorCapabilityInfo:           true,
		NavigatorCapabilityVersionControl: true,
		NavigatorCapabilityEnterFolder:    true,
		NavigatorCapabilityModifyProps:    true,
	}, shareNavigatorCapability)
	boolset.Sets(map[NavigatorCapability]bool{
		NavigatorCapabilityListChildren: true,
		NavigatorCapabilityDeleteFile:   true,
		NavigatorCapabilityLockFile:     true,
		NavigatorCapabilityRestore:      true,
		NavigatorCapabilityInfo:         true,
	}, trashNavigatorCapability)
	boolset.Sets(map[NavigatorCapability]bool{
		NavigatorCapabilityListChildren: true,
		NavigatorCapabilityDownloadFile: true,
		NavigatorCapabilityEnterFolder:  true,
	}, sharedWithMeNavigatorCapability)
}

// ==================== Base Navigator ====================
type (
	fileFilter    func(ctx context.Context, f *File) (*File, bool)
	baseNavigator struct {
		fileClient inventory.FileClient
		listFilter fileFilter
		user       *ent.User
		hasher     hashid.Encoder
		config     *setting.DBFS
	}
)

var defaultFilter = func(ctx context.Context, f *File) (*File, bool) { return f, true }

func newBaseNavigator(fileClient inventory.FileClient, filterFunc fileFilter, user *ent.User,
	hasher hashid.Encoder, config *setting.DBFS) *baseNavigator {
	return &baseNavigator{
		fileClient: fileClient,
		listFilter: filterFunc,
		user:       user,
		hasher:     hasher,
		config:     config,
	}
}

func (b *baseNavigator) walkNext(ctx context.Context, root *File, next string, isLeaf bool) (*File, error) {
	var model *ent.File
	if root != nil {
		model = root.Model
		if root.IsSymbolic() {
			return nil, ErrSymbolicFolderFound
		}

		root.mu.Lock()
		if child, ok := root.Children[next]; ok && !isLeaf {
			root.mu.Unlock()
			return child, nil
		}
		root.mu.Unlock()
	}

	child, err := b.fileClient.GetChildFile(ctx, model, b.user.ID, next, isLeaf)
	if err != nil {
		if ent.IsNotFound(err) {
			return nil, fs.ErrPathNotExist.WithError(err)
		}

		return nil, fmt.Errorf("faield to get child %q: %w", next, err)
	}

	return newFile(root, child), nil
}

// findRoot finds the root folder of the given child.
func (b *baseNavigator) findRoot(ctx context.Context, child *File) (*File, error) {
	root := child
	seen := make(map[int]bool)
	for {
		if seen[root.ID()] {
			return nil, fmt.Errorf("cycle in file hierarchy")
		}
		seen[root.ID()] = true
		newRoot, err := b.walkUp(ctx, root)
		if err != nil {
			if !ent.IsNotFound(err) {
				return nil, err
			}

			break
		}

		root = newRoot
	}

	return root, nil
}

func (b *baseNavigator) walkUp(ctx context.Context, child *File) (*File, error) {
	parent, err := b.fileClient.GetParentFile(ctx, child.Model, false)
	if err != nil {
		return nil, fmt.Errorf("failed to get parent for %q: %w", child.Name(), err)
	}

	return newParentFile(parent, child), nil
}

func (b *baseNavigator) children(ctx context.Context, parent *File, args *ListArgs) (*ListResult, error) {
	var model *ent.File
	if parent != nil {
		model = parent.Model
		if parent.Model.Type != int(types.FileTypeFolder) {
			return nil, fs.ErrPathNotExist
		}

		if parent.IsSymbolic() {
			return nil, ErrSymbolicFolderFound
		}

		parent.Path[pathIndexUser] = parent.Uri(false)
	}

	if args.Search != nil {
		return b.search(ctx, parent, args)
	}

	children, err := b.fileClient.GetChildFiles(ctx, &inventory.ListFileParameters{
		PaginationArgs: args.Page,
		SharedWithMe:   args.SharedWithMe,
	}, b.user.ID, model)
	if err != nil {
		return nil, fmt.Errorf("failed to get children: %w", err)
	}

	return &ListResult{
		Files: lo.FilterMap(children.Files, func(model *ent.File, index int) (*File, bool) {
			f := newFile(parent, model)
			return b.listFilter(ctx, f)
		}),
		MixedType:  children.MixedType,
		Pagination: children.PaginationResults,
	}, nil
}

func (b *baseNavigator) walk(ctx context.Context, levelFiles []*File, limit, depth int, f WalkFunc) error {
	return b.walkFiltered(ctx, levelFiles, limit, depth, f, nil)
}

// walkFiltered prunes hidden subtrees before visiting or listing their contents.
// Count every row fetched, including hidden rows, against the traversal budget.
func (b *baseNavigator) walkFiltered(ctx context.Context, levelFiles []*File, limit, depth int, f WalkFunc, visible func(*File) bool) error {
	if len(levelFiles) == 0 {
		return nil
	}

	owner := levelFiles[0].Owner()
	for level := 0; level <= depth && len(levelFiles) > 0; level++ {
		if len(levelFiles) > limit {
			return ErrFileCountLimitedReached
		}
		limit -= len(levelFiles)
		if visible != nil {
			levelFiles = slices.DeleteFunc(levelFiles, func(file *File) bool { return !visible(file) })
			if len(levelFiles) == 0 {
				break
			}
		}
		if err := f(levelFiles, level); err != nil {
			return err
		}
		if level == depth {
			break
		}
		folders := make([]*ent.File, 0)
		parents := make(map[int]*File)
		for _, folder := range levelFiles {
			if folder.Model.Type == int(types.FileTypeFolder) && !folder.IsSymbolic() {
				folders = append(folders, folder.Model)
				parents[folder.Model.ID] = folder
			}
		}
		if len(folders) == 0 {
			break
		}

		levelFiles = nil
		token := ""
		for {
			// Fetch one extra row to distinguish an exact fit from truncation.
			res, err := b.fileClient.GetChildFiles(ctx, &inventory.ListFileParameters{
				PaginationArgs: &inventory.PaginationArgs{
					UseCursorPagination: true,
					PageToken:           token,
					PageSize:            limit - len(levelFiles) + 1,
				},
				MixedType: true,
			}, owner.ID, folders...)
			if err != nil {
				return serializer.NewError(serializer.CodeDBError, "Failed to list children", err)
			}
			if len(res.Files) > limit-len(levelFiles) {
				return ErrFileCountLimitedReached
			}
			for _, model := range res.Files {
				levelFiles = append(levelFiles, newFile(parents[model.FileChildren], model))
			}
			if res.NextPageToken == "" {
				break
			}
			token = res.NextPageToken
		}
	}
	return nil
}

func (b *baseNavigator) search(ctx context.Context, parent *File, args *ListArgs) (*ListResult, error) {
	if parent == nil {
		// Performs mega search for all files in trash fs.
		children, err := b.fileClient.GetChildFiles(ctx, &inventory.ListFileParameters{
			PaginationArgs: args.Page,
			MixedType:      true,
			Search:         args.Search,
			SharedWithMe:   args.SharedWithMe,
		}, b.user.ID, nil)
		if err != nil {
			return nil, fmt.Errorf("failed to get children: %w", err)
		}

		return &ListResult{
			Files: lo.FilterMap(children.Files, func(model *ent.File, index int) (*File, bool) {
				f := newFile(parent, model)
				return b.listFilter(ctx, f)
			}),
			MixedType:  children.MixedType,
			Pagination: children.PaginationResults,
		}, nil
	}
	// Performs recursive search for all files under the given folder.
	walkedFolder := 1
	recursionLimitReached := walkedFolder > b.config.MaxRecursiveSearchedFolder
	parents := []map[int]*File{{parent.Model.ID: parent}}
	startLevel, innerPageToken, err := parseSearchPageToken(args.Page.PageToken)
	if err != nil {
		return nil, err
	}
	args.Page.PageToken = innerPageToken

	stepLevel := func(level int) (bool, error) {
		if recursionLimitReached {
			return true, nil
		}
		token := ""
		nextLevel := make(map[int]*File)
		// We don't need metadata in level search.
		listCtx := context.WithValue(ctx, inventory.LoadFilePublicMetadata{}, nil)
		listCtx = context.WithValue(listCtx, inventory.LoadFileShare{}, nil)
		for {
			// Fetch past the remaining budget to detect truncation.
			pageSize := max(defaultPageSize, b.config.MaxRecursiveSearchedFolder-walkedFolder+1)
			res, err := b.fileClient.GetChildFiles(listCtx,
				&inventory.ListFileParameters{
					PaginationArgs: &inventory.PaginationArgs{
						UseCursorPagination: true,
						PageToken:           token,
						PageSize:            pageSize,
					},
					FolderOnly: true,
				},
				parent.Model.OwnerID,
				lo.MapToSlice(parents[level], func(k int, f *File) *ent.File {
					return f.Model
				})...)
			if err != nil {
				return false, serializer.NewError(serializer.CodeDBError, "Failed to list children", err)
			}

			for _, model := range res.Files {
				if _, exists := nextLevel[model.ID]; exists {
					continue
				}
				if walkedFolder >= b.config.MaxRecursiveSearchedFolder {
					recursionLimitReached = true
					break
				}
				walkedFolder++
				p := parents[level][model.FileChildren]
				if p == nil || model.IsSymbolic || model.OwnerID != parent.Model.OwnerID {
					continue
				}
				f, visible := b.listFilter(ctx, newFile(p, model))
				if !visible {
					continue
				}
				f.Path[pathIndexUser] = p.Uri(false).Join(model.Name)
				nextLevel[model.ID] = f
			}
			if recursionLimitReached || res.NextPageToken == "" {
				break
			}

			token = res.NextPageToken
		}
		parents = append(parents, nextLevel)

		if len(nextLevel) == 0 {
			// All possible folders is searched
			return true, nil
		}

		return false, nil
	}

	// We need to walk from root folder to get the correct level.
	for level := 0; level < startLevel; level++ {
		stop, err := stepLevel(level)
		if err != nil {
			return nil, err
		}

		if stop {
			return &ListResult{
				MixedType:             true,
				Pagination:            &inventory.PaginationResults{IsCursor: true},
				RecursionLimitReached: recursionLimitReached,
			}, nil
		}
	}

	// Search files starting from current level
	res := make([]*File, 0, args.Page.PageSize)
	args.Page.UseCursorPagination = true
	originalPageSize := args.Page.PageSize
	stop := false
	budget := max(512, originalPageSize)
	if args.restrictedSearch {
		// Search across shares has no client-selectable sort. An ID-only
		// continuation cannot contain a hidden filename, size or timestamp.
		args.Page.OrderBy = "id"
	}
	for len(res) < originalPageSize && walkedFolder <= b.config.MaxRecursiveSearchedFolder && budget > 0 {
		left := originalPageSize - len(res)
		args.Page.PageSize = left
		if args.restrictedSearch {
			// A page may contain many hidden siblings. Avoid issuing one
			// query per match while keeping the work per request bounded.
			args.Page.PageSize = min(budget, max(left, 64))
		}
		query := &inventory.ListFileParameters{PaginationArgs: args.Page, MixedType: true, Search: args.Search}
		searchRes, err := b.fileClient.GetChildFiles(ctx, query,
			parent.Model.OwnerID,
			lo.MapToSlice(parents[startLevel], func(k int, f *File) *ent.File {
				return f.Model
			})...)

		if err != nil {
			return nil, serializer.NewError(serializer.CodeDBError, "Failed to search files", err)
		}

		newRes := lo.FilterMap(searchRes.Files, func(model *ent.File, index int) (*File, bool) {
			p := parents[startLevel][model.FileChildren]
			if p == nil || model.OwnerID != parent.Model.OwnerID {
				return nil, false
			}
			f := newFile(p, model)
			f.Path[pathIndexUser] = p.Uri(false).Join(model.Name)
			return b.listFilter(ctx, f)
		})
		if args.restrictedSearch {
			budget -= len(searchRes.Files)
			if len(newRes) > left {
				newRes = newRes[:left]
				searchRes.NextPageToken, err = inventory.GetFileNextPageToken(b.hasher, newRes[left-1].Model, query, false)
				if err != nil {
					return nil, err
				}
			}
		}
		res = append(res, newRes...)
		if args.StreamCallback != nil && (len(newRes) > 0 || !args.restrictedSearch) {
			args.StreamCallback(newRes)
		}

		args.Page.PageToken = searchRes.NextPageToken
		// If no more results under current level, move to next level
		if args.Page.PageToken == "" {
			if len(res) == originalPageSize {
				// Current page is full, no need to search more
				if recursionLimitReached {
					stop = true
				} else {
					startLevel++
				}
				break
			}

			finished, err := stepLevel(startLevel)
			if err != nil {
				return nil, err
			}

			if finished {
				stop = true
				// No more folders under next level, all result is presented
				break
			}

			startLevel++
		}
	}

	if args.StreamCallback != nil {
		// Clear res if it's streamed
		res = res[:0]
	}

	searchRes := &ListResult{
		Files:                 res,
		MixedType:             true,
		Pagination:            &inventory.PaginationResults{IsCursor: true},
		RecursionLimitReached: recursionLimitReached,
	}

	if walkedFolder <= b.config.MaxRecursiveSearchedFolder && !stop {
		searchRes.Pagination.NextPageToken = fmt.Sprintf("%d%s%s", startLevel, searchTokenSeparator, args.Page.PageToken)
	}

	return searchRes, nil
}

func parseSearchPageToken(token string) (int, string, error) {
	if token == "" {
		return 0, "", nil
	}

	depth, inner, ok := strings.Cut(token, searchTokenSeparator)
	if !ok || strings.Contains(inner, searchTokenSeparator) {
		return 0, "", fmt.Errorf("invalid page token")
	}

	level, err := strconv.Atoi(depth)
	if err != nil || level < 0 {
		return 0, "", fmt.Errorf("invalid page token level")
	}

	return level, inner, nil
}

func newMyUri() *fs.URI {
	res, _ := fs.NewUriFromString(constants.CloudreveScheme + "://" + string(constants.FileSystemMy))
	return res
}

func newMyIDUri(uid string) *fs.URI {
	res, _ := fs.NewUriFromString(fmt.Sprintf("%s://%s@%s", constants.CloudreveScheme, uid, constants.FileSystemMy))
	return res
}

func newTrashUri(name string) *fs.URI {
	res, _ := fs.NewUriFromString(fmt.Sprintf("%s://%s", constants.CloudreveScheme, constants.FileSystemTrash))
	return res.Join(name)
}

func newSharedWithMeUri(id string) *fs.URI {
	res, _ := fs.NewUriFromString(fmt.Sprintf("%s://%s", constants.CloudreveScheme, constants.FileSystemSharedWithMe))
	return res.Join(id)
}
