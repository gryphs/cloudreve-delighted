package dbfs

import (
	"context"
	"fmt"

	"github.com/cloudreve/Cloudreve/v4/application/constants"
	"github.com/cloudreve/Cloudreve/v4/ent"
	"github.com/cloudreve/Cloudreve/v4/inventory"
	"github.com/cloudreve/Cloudreve/v4/inventory/types"
	"github.com/cloudreve/Cloudreve/v4/pkg/boolset"
	"github.com/cloudreve/Cloudreve/v4/pkg/cache"
	"github.com/cloudreve/Cloudreve/v4/pkg/filemanager/eventhub"
	"github.com/cloudreve/Cloudreve/v4/pkg/filemanager/fs"
	"github.com/cloudreve/Cloudreve/v4/pkg/hashid"
	"github.com/cloudreve/Cloudreve/v4/pkg/logging"
	"github.com/cloudreve/Cloudreve/v4/pkg/serializer"
	"github.com/cloudreve/Cloudreve/v4/pkg/setting"
)

var (
	ErrShareNotFound = serializer.NewError(serializer.CodeNotFound, "Shared file does not exist", nil)
	ErrNotPurchased  = serializer.NewError(serializer.CodePurchaseRequired, "Purchase required to access this share", nil)
)

const (
	PurchaseTicketHeader = constants.CrHeaderPrefix + "Purchase-Ticket"
)

var shareNavigatorCapability = &boolset.BooleanSet{}

// NewShareNavigator creates a navigator for user's "shared" file system.
func NewShareNavigator(u *ent.User, fileClient inventory.FileClient, shareClient inventory.ShareClient,
	l logging.Logger, config *setting.DBFS, hasher hashid.Encoder) Navigator {
	n := &shareNavigator{
		user:        u,
		l:           l,
		fileClient:  fileClient,
		shareClient: shareClient,
		config:      config,
	}
	n.baseNavigator = newBaseNavigator(fileClient, n.visibleChild, u, hasher, config)
	return n
}

type (
	shareNavigator struct {
		l           logging.Logger
		user        *ent.User
		fileClient  inventory.FileClient
		shareClient inventory.ShareClient
		config      *setting.DBFS

		*baseNavigator
		shareRoot       *File
		singleFileShare bool
		ownerRoot       *File
		share           *ent.Share
		owner           *ent.User
		disableRecycle  bool
		persist         func()
	}

	shareNavigatorState struct {
		ShareRoot       *File
		OwnerRoot       *File
		SingleFileShare bool
		Share           *ent.Share
		Owner           *ent.User
	}
)

func (n *shareNavigator) PersistState(kv cache.Driver, key string) {
	n.disableRecycle = true
	n.persist = func() {
		kv.Set(key, shareNavigatorState{
			ShareRoot:       n.shareRoot,
			OwnerRoot:       n.ownerRoot,
			SingleFileShare: n.singleFileShare,
			Share:           n.share,
			Owner:           n.owner,
		}, ContextHintTTL)
	}
}

func (n *shareNavigator) RestoreState(s State) error {
	n.disableRecycle = true
	if state, ok := s.(shareNavigatorState); ok {
		n.shareRoot = state.ShareRoot
		n.ownerRoot = state.OwnerRoot
		n.singleFileShare = state.SingleFileShare
		n.share = state.Share
		n.owner = state.Owner
		return nil
	}

	return fmt.Errorf("invalid state type: %T", s)
}

func (n *shareNavigator) Recycle() {
	if n.persist != nil {
		n.persist()
		n.persist = nil
	}

	if !n.disableRecycle {
		if n.ownerRoot != nil {
			n.ownerRoot.Recycle()
		} else if n.shareRoot != nil {
			n.shareRoot.Recycle()
		}
	}
}

func (n *shareNavigator) Root(ctx context.Context, path *fs.URI) (*File, error) {
	ctx = context.WithValue(ctx, inventory.LoadShareUser{}, true)
	ctx = context.WithValue(ctx, inventory.LoadUserGroup{}, true)
	ctx = context.WithValue(ctx, inventory.LoadShareFile{}, true)
	share, err := n.shareClient.GetByHashID(ctx, path.ID(hashid.EncodeUserID(n.hasher, n.user.ID)))
	if err != nil {
		return nil, ErrShareNotFound.WithError(err)
	}

	if err := inventory.IsValidShare(share); err != nil {
		return nil, ErrShareNotFound.WithError(err)
	}

	n.owner = share.Edges.User

	// Check password
	if share.Password != "" && share.Password != path.Password() {
		return nil, ErrShareIncorrectPassword
	}

	n.share = share
	if !inventory.CanViewShare(share, n.user, n.hasher) {
		return nil, ErrShareNotFound
	}
	if n.owner.ID != n.user.ID && share.Props != nil && share.Props.Price > 0 && !inventory.FreeShares(n.user) && !inventory.Purchased(ctx, n.shareClient, share.ID, n.user.ID) {
		return nil, ErrNotPurchased
	}
	// Share permission setting should overwrite root folder's permission
	n.shareRoot = newFile(nil, share.Edges.File)

	// Find the user side root of the file.
	ownerRoot, err := n.findRoot(ctx, n.shareRoot)
	if err != nil {
		return nil, err
	}

	if n.shareRoot.Type() == types.FileTypeFile {
		n.singleFileShare = true
		n.shareRoot = n.shareRoot.Parent
	}

	n.shareRoot.Path[pathIndexUser] = path.Root()
	n.shareRoot.OwnerModel = n.owner
	n.shareRoot.IsUserRoot = true
	n.shareRoot.hideHistory = n.owner.ID != n.user.ID
	n.shareRoot.disableView = (share.Props == nil || !share.Props.ShareView) && n.user.ID != n.owner.ID
	if n.rights(n.shareRoot)&inventory.View == 0 {
		return nil, ErrShareNotFound
	}
	n.shareRoot.CapabilitiesBs = n.permissions(n.shareRoot)

	// Check if any ancestors is deleted
	if ownerRoot.Name() != inventory.RootFolderName {
		return nil, ErrShareNotFound
	}

	if n.user.ID != n.owner.ID && !n.user.Edges.Group.Permissions.Enabled(int(types.GroupPermissionShareDownload)) {
		if inventory.IsAnonymousUser(n.user) {
			return nil, serializer.NewError(
				serializer.CodeAnonymouseAccessDenied,
				fmt.Sprintf("You don't have permission to access share links"),
				err,
			)
		}

		return nil, serializer.NewError(
			serializer.CodeNoPermissionErr,
			fmt.Sprintf("You don't have permission to access share links"),
			err,
		)
	}

	n.ownerRoot = ownerRoot
	n.ownerRoot.Path[pathIndexRoot] = newMyIDUri(hashid.EncodeUserID(n.hasher, n.owner.ID))
	n.share = share
	return n.shareRoot, nil
}

func (n *shareNavigator) To(ctx context.Context, path *fs.URI) (*File, error) {
	if n.shareRoot == nil {
		root, err := n.Root(ctx, path)
		if err != nil {
			return nil, err
		}

		n.shareRoot = root
	}

	elements := path.Elements()

	if n.singleFileShare {
		if len(elements) == 0 {
			return n.shareRoot, nil
		}

		// The root is the owner's parent folder, not an authorized subtree.
		if len(elements) != 1 {
			return nil, fs.ErrPathNotExist
		}

		file, err := n.latestSharedSingleFile(ctx)
		if err != nil {
			return nil, err
		}

		if file.Name() != elements[0] {
			return nil, fs.ErrPathNotExist
		}

		if n.rights(file)&inventory.View == 0 {
			return nil, ErrShareNotFound
		}
		return file, nil
	}

	current, lastAncestor := n.shareRoot, n.shareRoot
	var err error
	for index, element := range elements {
		lastAncestor = current
		current, err = n.walkNext(ctx, current, element, index == len(elements)-1)
		if err != nil {
			return lastAncestor, fmt.Errorf("failed to walk into %q: %w", element, err)
		}
	}

	return current, nil
}

func (n *shareNavigator) walkNext(ctx context.Context, root *File, next string, isLeaf bool) (*File, error) {
	nextFile, err := n.baseNavigator.walkNext(ctx, root, next, isLeaf)
	if err != nil {
		return nil, err
	}

	if n.rights(nextFile)&inventory.View == 0 {
		return nil, ErrShareNotFound
	}
	nextFile.CapabilitiesBs = n.permissions(nextFile)
	return nextFile, nil
}

// Use the same visibility check before counting a result, descending into
// a folder or sending a streamed response. Filtering a finished page can
// leak a hidden filename in its cursor and leave an empty page.
func (n *shareNavigator) visibleChild(_ context.Context, child *File) (*File, bool) {
	if n.owner == nil || child.OwnerID() != n.owner.ID || n.rights(child)&inventory.View == 0 {
		return nil, false
	}
	child.CapabilitiesBs = n.permissions(child)
	return child, true
}

func (n *shareNavigator) Children(ctx context.Context, parent *File, args *ListArgs) (*ListResult, error) {
	if n.singleFileShare {
		if args != nil && args.Search != nil {
			return n.searchSingleFile(ctx, args)
		}
		file, err := n.latestSharedSingleFile(ctx)
		if err != nil {
			return nil, err
		}

		return &ListResult{
			Files:          []*File{file},
			Pagination:     &inventory.PaginationResults{},
			SingleFileView: true,
		}, nil
	}
	if args.Search != nil {
		request, page := *args, *args.Page
		request.restrictedSearch = true
		request.Page = &page
		return n.baseNavigator.children(ctx, parent, &request)
	}
	return n.baseNavigator.children(ctx, parent, args)
}

func (n *shareNavigator) searchSingleFile(ctx context.Context, args *ListArgs) (*ListResult, error) {
	if n.share == nil || n.shareRoot == nil || n.owner == nil {
		return nil, ErrShareNotFound
	}
	source := n.share.Edges.File
	if source == nil || source.ID <= 0 {
		return nil, ErrShareNotFound
	}
	// The parent is only a navigation aid. Restrict SQL to the exact file
	// and never expose the parent, including when no conditions matched.
	batch, err := n.fileClient.GetChildFiles(ctx, &inventory.ListFileParameters{
		PaginationArgs: args.Page, MixedType: true, Search: args.Search, SingleFileID: source.ID,
	}, n.owner.ID, n.shareRoot.Model)
	if err != nil {
		return nil, err
	}
	result := &ListResult{SingleFileView: true, MixedType: true, Pagination: batch.PaginationResults}
	for _, model := range batch.Files {
		if model.ID != source.ID || model.FileChildren != n.shareRoot.ID() {
			return nil, ErrShareNotFound
		}
		child, ok := n.visibleChild(ctx, newFile(n.shareRoot, model))
		if !ok {
			return nil, ErrShareNotFound
		}
		result.Files = append(result.Files, child)
	}
	return result, nil
}

func (n *shareNavigator) latestSharedSingleFile(ctx context.Context) (*File, error) {
	if n.singleFileShare {
		file, err := n.fileClient.GetByID(ctx, n.share.Edges.File.ID)
		if err != nil {
			return nil, err
		}

		f := newFile(n.shareRoot, file)
		f.OwnerModel = n.shareRoot.OwnerModel
		if n.rights(f)&inventory.View == 0 {
			return nil, ErrShareNotFound
		}
		f.CapabilitiesBs = n.permissions(f)

		return f, nil
	}

	return nil, fs.ErrPathNotExist
}

func (n *shareNavigator) Capabilities(isSearching bool) *fs.NavigatorProps {
	res := &fs.NavigatorProps{
		Capability:            n.permissions(n.shareRoot),
		OrderDirectionOptions: fullOrderDirectionOption,
		OrderByOptions:        fullOrderByOption,
		MaxPageSize:           n.config.MaxPageSize,
	}

	if isSearching {
		res.OrderByOptions = nil
		res.OrderDirectionOptions = nil
	}

	return res
}

func (n *shareNavigator) FollowTx(ctx context.Context) (func(), error) {
	if _, ok := ctx.Value(inventory.TxCtx{}).(*inventory.Tx); !ok {
		return nil, fmt.Errorf("navigator: no inherited transaction found in context")
	}
	newFileClient, _, _, err := inventory.WithTx(ctx, n.fileClient)
	if err != nil {
		return nil, err
	}

	newShareClient, _, _, err := inventory.WithTx(ctx, n.shareClient)
	if err != nil {
		return nil, err
	}

	oldFileClient, oldShareClient := n.fileClient, n.shareClient
	revert := func() {
		n.fileClient = oldFileClient
		n.shareClient = oldShareClient
		n.baseNavigator.fileClient = oldFileClient
	}

	n.fileClient = newFileClient
	n.shareClient = newShareClient
	n.baseNavigator.fileClient = newFileClient
	return revert, nil
}

func (n *shareNavigator) ExecuteHook(ctx context.Context, hookType fs.HookType, file *File) error {
	switch hookType {
	case fs.HookTypeBeforeDownload:
		return n.shareClient.Downloaded(ctx, n.share)
	}
	return nil
}

// Only downloads may omit inaccessible children. Mutations still require
// permission for the entire tree and use Walk below.
func (n *shareNavigator) walkVisible(ctx context.Context, files []*File, limit, depth int, f WalkFunc) error {
	return n.baseNavigator.walkFiltered(ctx, files, limit, depth, f, func(file *File) bool {
		return n.rights(file)&inventory.View != 0
	})
}

func (n *shareNavigator) Walk(ctx context.Context, levelFiles []*File, limit, depth int, f WalkFunc) error {
	return n.baseNavigator.walk(ctx, levelFiles, limit, depth, func(files []*File, level int) error {
		for _, file := range files {
			if n.rights(file)&inventory.View == 0 {
				return ErrShareNotFound
			}
		}
		return f(files, level)
	})
}

func (n *shareNavigator) GetView(ctx context.Context, file *File) *types.ExplorerView {
	return file.View()
}

// ResolveShareWatch reuses the ordinary share navigator, including payment,
// password, group, trash and ACL checks. It does not record a visit or
// persist a navigator hint. The caller must pass a fresh navigator.
func ResolveShareWatch(ctx context.Context, nav Navigator, uri *fs.URI) (eventhub.Watch, error) {
	n, ok := nav.(*shareNavigator)
	if !ok || uri == nil || uri.FileSystem() != constants.FileSystemShare || uri.ID("") == "" {
		return eventhub.Watch{}, ErrShareNotFound
	}
	root, err := n.Root(ctx, uri.Root())
	if err != nil {
		return eventhub.Watch{}, err
	}
	if n.singleFileShare {
		root, err = n.latestSharedSingleFile(ctx)
		if err != nil {
			return eventhub.Watch{}, err
		}
	}
	watch := eventhub.Watch{OwnerID: n.owner.ID, ShareID: n.share.ID, RootID: root.ID(), Rights: n.rights(root)}
	for p := root.Parent; p != nil; p = p.Parent {
		watch.Ancestors = append(watch.Ancestors, p.ID())
	}
	return watch, nil
}
