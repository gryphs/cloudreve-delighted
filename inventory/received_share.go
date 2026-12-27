package inventory

import (
	"context"
	"errors"
	"slices"
	"strings"
	"time"
	"unicode/utf8"

	"entgo.io/ent/dialect/sql"
	"github.com/cloudreve/Cloudreve/v4/ent"
	"github.com/cloudreve/Cloudreve/v4/ent/file"
	"github.com/cloudreve/Cloudreve/v4/ent/group"
	"github.com/cloudreve/Cloudreve/v4/ent/metadata"
	"github.com/cloudreve/Cloudreve/v4/ent/predicate"
	"github.com/cloudreve/Cloudreve/v4/ent/share"
	sr "github.com/cloudreve/Cloudreve/v4/ent/sharerecipient"
	"github.com/cloudreve/Cloudreve/v4/ent/user"
	"github.com/cloudreve/Cloudreve/v4/inventory/types"
	"github.com/cloudreve/Cloudreve/v4/pkg/hashid"
	"github.com/samber/lo"
)

var ErrReceivedShareRequest = errors.New("invalid received share query")

// ReceivedShare deliberately excludes the link password, raw ACL, note,
// purchase records and source path. The service encodes both IDs.
type ReceivedShare struct {
	ID                int
	OwnerID           int
	OwnerNick         string
	OwnerAvatar       string
	CreatedAt         time.Time
	Expires           *time.Time
	Via               string
	AccessMask        int
	PasswordProtected bool
	Name              string
	SourceType        *types.FileType
	Price             int64
}

const receivedScanLimit = 500

type recipientKeys struct {
	person, group string
}

func (c *shareClient) ListReceived(ctx context.Context, uid int, name, cursor string, size int) ([]ReceivedShare, *PaginationResults, error) {
	if uid <= 0 || size < 1 || size > 100 || len(cursor) > 512 || !utf8.ValidString(name) || utf8.RuneCountInString(name) > 255 || strings.ContainsRune(name, 0) {
		return nil, nil, ErrReceivedShareRequest
	}
	name = strings.ToLower(strings.TrimSpace(name))
	keys := recipientKeys{person: hashid.EncodeUserID(c.hasher, uid)}
	var before int
	if cursor != "" {
		token, err := pageTokenFromString(cursor, c.hasher, hashid.ReceivedShareCursor)
		if err != nil || token.ID <= 0 || token.String != keys.person {
			return nil, nil, ErrReceivedShareRequest
		}
		before = token.ID
	}
	items := make([]ReceivedShare, 0, size)
	page := &PaginationResults{PageSize: size, IsCursor: true}
	// Check current membership and download permission on every page, even
	// when the session was established before a group change.
	u, err := c.client.User.Query().Where(user.ID(uid), user.StatusEQ(user.StatusActive)).
		Select(user.FieldID, user.FieldGroupUsers).
		WithGroup(func(q *ent.GroupQuery) { q.Select(group.FieldID, group.FieldPermissions) }).Only(ctx)
	if ent.IsNotFound(err) {
		return items, page, nil
	}
	if err != nil {
		return nil, nil, err
	}
	if u.Edges.Group == nil || u.Edges.Group.Permissions == nil || !u.Edges.Group.Permissions.Enabled(int(types.GroupPermissionShareDownload)) {
		return items, page, nil
	}
	keys.group = "group:" + hashid.EncodeGroupID(c.hasher, u.GroupUsers)
	ids, err := c.receivedCandidates(ctx, keys, before)
	if err != nil {
		return nil, nil, err
	}

	var next int
	if len(ids) > receivedScanLimit {
		ids = ids[:receivedScanLimit]
		next = ids[len(ids)-1]
	}
	for _, batch := range lo.Chunk(ids, max(64, size+1)) {
		visible, err := c.resolveReceived(ctx, u, keys, name, batch)
		if err != nil {
			return nil, nil, err
		}
		if len(items)+len(visible) > size {
			items = append(items, visible[:size-len(items)]...)
			next = items[size-1].ID
			break
		}
		items = append(items, visible...)
	}
	if next != 0 {
		page.NextPageToken, err = (&PageToken{ID: next, String: keys.person}).Encode(c.hasher, hashid.EncodeReceivedShareCursor)
		if err != nil {
			return nil, nil, err
		}
	}
	return items, page, nil
}

// Use two bounded index scans instead of sorting or deduplicating the entire
// group's history in SQL. A link can target both the person and their group.
func (c *shareClient) receivedCandidates(ctx context.Context, keys recipientKeys, before int) ([]int, error) {
	var ids []int
	for _, key := range []string{keys.person, keys.group} {
		q := c.client.ShareRecipient.Query().Where(sr.Recipient([]byte(key)))
		if before > 0 {
			q.Where(predicate.ShareRecipient(sql.FieldLT(sr.FieldShareID, before)))
		}
		matches, err := q.Order(ent.Desc(sr.FieldShareID)).Limit(receivedScanLimit + 1).
			Select(sr.FieldShareID).Ints(ctx)
		if err != nil {
			return nil, err
		}
		ids = append(ids, matches...)
	}
	slices.Sort(ids)
	ids = slices.Compact(ids)
	slices.Reverse(ids)
	return ids, nil
}

func (c *shareClient) resolveReceived(ctx context.Context, u *ent.User, keys recipientKeys, name string, ids []int) ([]ReceivedShare, error) {
	query := c.client.Share.Query().Where(share.IDIn(ids...), share.PropsNotNil(),
		share.Or(share.ExpiresIsNil(), share.ExpiresGT(time.Now())),
		share.Or(share.RemainDownloadsIsNil(), share.RemainDownloadsGT(0))).
		WithUser(func(q *ent.UserQuery) {
			q.Where(user.IDNEQ(u.ID), user.StatusEQ(user.StatusActive)).
				Select(user.FieldID, user.FieldStatus, user.FieldNick, user.FieldAvatar)
		}).
		WithFile(func(q *ent.FileQuery) {
			q.Where(file.FileChildrenNotNil(), file.IsSymbolic(false),
				file.TypeIn(int(types.FileTypeFile), int(types.FileTypeFolder)),
				file.Not(file.HasMetadataWith(metadata.Name(MetadataUploadSessionID), metadata.DeletedAtIsNil()))).
				Select(file.FieldID, file.FieldName, file.FieldOwnerID, file.FieldType, file.FieldFileChildren, file.FieldProps)
		})
	if name != "" {
		query.Where(share.Or(share.PasswordIsNil(), share.Password("")))
	}
	links, err := query.Order(ent.Desc(share.FieldID)).All(ctx)
	if err != nil {
		return nil, err
	}

	sources := make([]*ent.File, 0, len(links))
	candidates := make([]*ent.Share, 0, len(links))
	for _, link := range links {
		if IsValidShare(link) != nil || link.Props == nil || !CanViewShare(link, u, c.hasher) {
			continue
		}
		access := link.Props.Access
		if access[keys.person]&View == 0 && access[keys.group]&View == 0 {
			continue // an obsolete index row must never expose an everyone-only grant
		}
		source := link.Edges.File
		if name != "" && (link.Password != "" || !strings.Contains(strings.ToLower(source.Name), name)) {
			continue
		}
		sources = append(sources, source)
		candidates = append(candidates, link)
	}
	nodes, err := fileAncestry(ctx, c.client, sources, true)
	if err != nil {
		return nil, err
	}

	items := make([]ReceivedShare, 0, len(candidates))
	for _, link := range candidates {
		source, owner := link.Edges.File, link.Edges.User
		if _, ok := pathToRoot(source, nodes); !ok {
			continue
		}
		mask := receivedAccess(link, nodes[source.FileChildren], u, c.hasher)
		if mask&View == 0 {
			continue
		}
		item := ReceivedShare{
			ID: link.ID, OwnerID: owner.ID, OwnerNick: owner.Nick, OwnerAvatar: owner.Avatar,
			CreatedAt: link.CreatedAt, Expires: link.Expires, Via: "group", AccessMask: mask,
			PasswordProtected: link.Password != "",
		}
		if _, ok := link.Props.Access[keys.person]; ok {
			item.Via = "user"
		}
		if !item.PasswordProtected {
			kind := types.FileType(source.Type)
			item.Name, item.SourceType, item.Price = source.Name, &kind, link.Props.Price
		}
		items = append(items, item)
	}
	return items, nil
}

// Match dbfs.shareNavigator.rights at the share root. Folder links start
// at the folder itself. Single-file links use its parent as the virtual root,
// and grant no permission to create or remove siblings.
func receivedAccess(link *ent.Share, parent *ent.File, u *ent.User, h hashid.Encoder) int {
	mask := Rights(link.Props.Access, u, h)
	source := link.Edges.File
	if source.Props != nil && len(source.Props.Access) > 0 {
		mask &= Rights(source.Props.Access, u, h)
	}
	if types.FileType(source.Type) == types.FileTypeFile {
		mask &= View | Modify | Comment
		if parent.Props != nil && len(parent.Props.Access) > 0 {
			mask &= Rights(parent.Props.Access, u, h)
		}
	}
	return mask
}
