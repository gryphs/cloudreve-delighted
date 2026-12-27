package share

import (
	"errors"
	"time"

	"github.com/cloudreve/Cloudreve/v4/application/dependency"
	"github.com/cloudreve/Cloudreve/v4/inventory"
	"github.com/cloudreve/Cloudreve/v4/inventory/types"
	"github.com/cloudreve/Cloudreve/v4/pkg/hashid"
	"github.com/cloudreve/Cloudreve/v4/pkg/serializer"
	"github.com/gin-gonic/gin"
)

type ReceivedShareService struct {
	PageSize int    `form:"page_size,default=30" binding:"min=1,max=100"`
	Cursor   string `form:"next_page_token" binding:"max=512"`
	Query    string `form:"q" binding:"max=255"`
}

type ReceivedSharesResponse struct {
	Shares     []ReceivedShare              `json:"shares"`
	Pagination *inventory.PaginationResults `json:"pagination"`
}

// Only the identity needed to display the sender. Profile settings, contact
// details and membership are not part of this view.
type ReceivedShareOwner struct {
	ID       string `json:"id"`
	Nickname string `json:"nickname"`
	Avatar   string `json:"avatar,omitempty"`
}

type ReceivedShare struct {
	ID                string             `json:"id"`
	Owner             ReceivedShareOwner `json:"owner"`
	CreatedAt         time.Time          `json:"created_at"`
	Expires           *time.Time         `json:"expires,omitempty"`
	AccessMask        int                `json:"access_mask"`
	Via               string             `json:"via"`
	PasswordProtected bool               `json:"password_protected,omitempty"`
	Name              string             `json:"name,omitempty"`
	SourceType        *types.FileType    `json:"source_type,omitempty"`
	Price             int64              `json:"price,omitempty"`
}

func (s *ReceivedShareService) List(c *gin.Context) (*ReceivedSharesResponse, error) {
	d := dependency.FromContext(c)
	items, page, err := d.ShareClient().ListReceived(c, inventory.UserFromContext(c).ID, s.Query, s.Cursor, s.PageSize)
	if errors.Is(err, inventory.ErrReceivedShareRequest) {
		return nil, serializer.NewError(serializer.CodeParamErr, "Invalid received share query", nil)
	}
	if err != nil {
		return nil, serializer.NewError(serializer.CodeDBError, "Failed to list received shares", err)
	}
	h := d.HashIDEncoder()
	response := &ReceivedSharesResponse{Shares: make([]ReceivedShare, 0, len(items)), Pagination: page}
	for _, item := range items {
		response.Shares = append(response.Shares, ReceivedShare{
			ID:        hashid.EncodeShareID(h, item.ID),
			Owner:     ReceivedShareOwner{ID: hashid.EncodeUserID(h, item.OwnerID), Nickname: item.OwnerNick, Avatar: item.OwnerAvatar},
			CreatedAt: item.CreatedAt, Expires: item.Expires, AccessMask: item.AccessMask, Via: item.Via,
			PasswordProtected: item.PasswordProtected, Name: item.Name, SourceType: item.SourceType, Price: item.Price,
		})
	}
	return response, nil
}
