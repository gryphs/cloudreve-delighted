package inventory

import (
	"context"
	"errors"
	"strings"

	"entgo.io/ent/dialect"
	"entgo.io/ent/dialect/sql"
	"github.com/cloudreve/Cloudreve/v4/ent"
	"github.com/cloudreve/Cloudreve/v4/ent/file"
	"github.com/cloudreve/Cloudreve/v4/ent/group"
	"github.com/cloudreve/Cloudreve/v4/ent/metadata"
	"github.com/cloudreve/Cloudreve/v4/ent/purchase"
	"github.com/cloudreve/Cloudreve/v4/ent/share"
	"github.com/cloudreve/Cloudreve/v4/ent/user"
	"github.com/cloudreve/Cloudreve/v4/inventory/debug"
	"github.com/cloudreve/Cloudreve/v4/inventory/types"
	"github.com/cloudreve/Cloudreve/v4/pkg/hashid"
)

var (
	ErrDiscussionDenied   = errors.New("discussion unavailable")
	ErrDiscussionRequest  = errors.New("invalid discussion request")
	ErrDiscussionConflict = errors.New("discussion changed")
)

// DiscussionTarget is derived from the signed-in user and parsed file URI.
// Never persist the password or trust the client to supply an owner/scope.
type DiscussionTarget struct {
	UserID, FileID, ShareID int
	Elements                []string
	Password                string `json:"-"`
}

type Discussion struct {
	db     *ent.Client
	hasher hashid.Encoder
}

func NewDiscussion(db *ent.Client, hasher hashid.Encoder) *Discussion {
	return &Discussion{db: db, hasher: hasher}
}

type discussionScope struct {
	db                      *ent.Client
	userID, fileID, shareID int
	owner                   bool
	notification            Change
	written                 bool
}

// Lock the data used to authorize the operation through its transaction.
// SQLite uses a single connection, MariaDB requires LOCK IN SHARE MODE.
func discussionReadLock(s *sql.Selector) {
	switch s.Dialect() {
	case dialect.MySQL:
		s.ForShare(sql.WithLockClause("LOCK IN SHARE MODE"))
	case dialect.Postgres:
		s.ForShare()
	}
}

func (d *Discussion) run(ctx context.Context, target DiscussionTarget, fn func(context.Context, *discussionScope) error) error {
	if target.FileID <= 0 || target.UserID <= 0 || target.ShareID < 0 {
		return ErrDiscussionDenied
	}
	ctx = context.WithValue(ctx, debug.SkipDbLogging{}, true)
	tx, err := d.db.Tx(ctx)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	scope := &discussionScope{db: tx.Client(), userID: target.UserID, fileID: target.FileID, shareID: target.ShareID}
	if err = scope.authorize(ctx, target, d.hasher); err != nil {
		if ent.IsNotFound(err) {
			return ErrDiscussionDenied
		}
		return err
	}
	if err = fn(ctx, scope); err != nil {
		return err
	}
	if err = tx.Commit(); err != nil {
		return err
	}
	if scope.written {
		NotifyAfterCommit(ctx, scope.notification)
	}
	return nil
}

func (s *discussionScope) authorize(ctx context.Context, target DiscussionTarget, h hashid.Encoder) error {
	actorQuery := s.db.User.Query().Unique(false).
		Where(user.ID(s.userID), user.StatusEQ(user.StatusActive), discussionReadLock).
		Select(user.FieldID, user.FieldGroupUsers)
	if target.ShareID > 0 {
		actorQuery.WithGroup(func(q *ent.GroupQuery) {
			q.Unique(false).Where(discussionReadLock).Select(group.FieldID, group.FieldPermissions, group.FieldSettings)
		})
	}
	actor, err := actorQuery.Only(ctx)
	if err != nil {
		return err
	}

	ownerID := actor.ID
	var link *ent.Share
	if target.ShareID > 0 {
		link, err = s.db.Share.Query().Unique(false).Where(share.ID(target.ShareID), discussionReadLock).
			WithUser(func(q *ent.UserQuery) {
				q.Unique(false).Where(discussionReadLock).Select(user.FieldID, user.FieldStatus)
			}).
			WithFile(func(q *ent.FileQuery) {
				q.Unique(false).Where(discussionReadLock).
					Select(file.FieldID, file.FieldType, file.FieldOwnerID, file.FieldFileChildren)
			}).Only(ctx)
		if err != nil {
			return err
		}
		if IsValidShare(link) != nil || link.Password != "" && link.Password != target.Password {
			return ErrDiscussionDenied
		}
		ownerID = link.Edges.User.ID
		if actor.ID != ownerID {
			g := actor.Edges.Group
			if g == nil || g.Permissions == nil || !g.Permissions.Enabled(int(types.GroupPermissionShareDownload)) ||
				link.Props == nil || !allowsComment(link.Props.Access, actor, h) {
				return ErrDiscussionDenied
			}
			if link.Props.Price > 0 && !FreeShares(actor) {
				if _, err = s.db.Purchase.Query().Unique(false).
					Where(purchase.Link(link.ID), purchase.Buyer(actor.ID), purchase.Paid(true), discussionReadLock).OnlyID(ctx); err != nil {
					return err
				}
			}
		}
	}
	s.owner = ownerID == actor.ID
	s.notification = Change{Kind: ChangeDiscussion, OwnerID: ownerID}
	nodes, err := s.currentPath(ctx, ownerID)
	if err != nil {
		return err
	}
	if HasChangeSink(ctx) {
		for _, node := range nodes {
			s.notification.Path = append(s.notification.Path, SnapshotNode(node))
		}
	}
	// nodes is leaf-first, ending in the owner's account root. Match
	// names *and* the exact share root ID, including a bare folder URI.
	depth := len(target.Elements)
	if depth >= len(nodes) {
		return ErrDiscussionDenied
	}
	for i, element := range target.Elements {
		if nodes[depth-1-i].Name != element {
			return ErrDiscussionDenied
		}
	}
	if link == nil {
		if depth != len(nodes)-1 {
			return ErrDiscussionDenied
		}
		return nil
	}
	source := link.Edges.File
	if types.FileType(source.Type) == types.FileTypeFile {
		// A single-file link exposes just that file. Its immediate parent
		// is the navigator's virtual root and may further restrict rights.
		if depth != 1 || source.ID != s.fileID {
			return ErrDiscussionDenied
		}
	} else if nodes[depth].ID != source.ID {
		return ErrDiscussionDenied
	}
	if !s.owner {
		for _, node := range nodes[:depth+1] {
			if node.Props != nil && len(node.Props.Access) > 0 && !allowsComment(node.Props.Access, actor, h) {
				return ErrDiscussionDenied
			}
		}
	}
	if IsShareExpired(link) != nil {
		return ErrDiscussionDenied
	}
	return nil
}

func allowsComment(rules types.AccessRules, actor *ent.User, h hashid.Encoder) bool {
	const required = View | Comment
	return Rights(rules, actor, h)&required == required
}

// Re-read the complete path without navigator caches. Resolve by ID and
// compare it to the supplied path, so a replacement at the old location
// can never inherit a document's discussions.
func (s *discussionScope) currentPath(ctx context.Context, ownerID int) ([]*ent.File, error) {
	var nodes []*ent.File
	seen := make(map[int]bool)
	for id := s.fileID; id > 0 && !seen[id]; {
		seen[id] = true
		query := s.db.File.Query().Unique(false).
			Where(file.ID(id), file.OwnerID(ownerID), file.IsSymbolic(false), discussionReadLock)
		if id == s.fileID {
			query.Where(file.FileChildrenNotNil(), file.TypeIn(int(types.FileTypeFile), int(types.FileTypeFolder)),
				file.Not(file.HasMetadataWith(metadata.Name(MetadataUploadSessionID), metadata.DeletedAtIsNil())))
		} else {
			query.Where(file.Type(int(types.FileTypeFolder)))
		}
		node, err := query.Select(file.FieldID, file.FieldFileChildren, file.FieldName, file.FieldProps).Only(ctx)
		if err != nil {
			return nil, err
		}
		nodes = append(nodes, node)
		if node.FileChildren == 0 {
			if len(nodes) > 1 && node.Name == RootFolderName {
				return nodes, nil
			}
			break
		}
		if node.Name == "" || node.Name == "." || node.Name == ".." || strings.Contains(node.Name, "/") {
			break
		}
		id = node.FileChildren
	}
	return nil, ErrDiscussionDenied
}
