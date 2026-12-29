package share

import (
	"context"
	"fmt"
	"time"

	"github.com/cloudreve/Cloudreve/v4/application/dependency"
	"github.com/cloudreve/Cloudreve/v4/ent"
	"github.com/cloudreve/Cloudreve/v4/ent/user"
	"github.com/cloudreve/Cloudreve/v4/inventory"
	"github.com/cloudreve/Cloudreve/v4/inventory/types"
	"github.com/cloudreve/Cloudreve/v4/pkg/filemanager/fs"
	"github.com/cloudreve/Cloudreve/v4/pkg/filemanager/manager"
	"github.com/cloudreve/Cloudreve/v4/pkg/hashid"
	"github.com/cloudreve/Cloudreve/v4/pkg/serializer"
	"github.com/cloudreve/Cloudreve/v4/service/explorer"
	"github.com/gin-gonic/gin"
)

type (
	// ShareCreateService 创建新分享服务
	ShareCreateService struct {
		Access          types.AccessRules        `json:"access" binding:"max=100"`
		Price           int64                    `json:"price" binding:"min=0,max=1000000000"`
		Uri             string                   `json:"uri" binding:"required"`
		FileID          explorer.RequestedFileID `json:"file_id" binding:"max=100"`
		IsPrivate       bool                     `json:"is_private"`
		Password        string                   `json:"password" binding:"omitempty,max=32,alphanum"`
		RemainDownloads int                      `json:"downloads" binding:"min=0,max=2147483647"`
		KeepDownloads   bool                     `json:"keep_downloads"`
		Expire          int                      `json:"expire" binding:"min=0,max=9223372036"`
		KeepExpire      bool                     `json:"keep_expire"`
		ShareView       bool                     `json:"share_view"`
		ShowReadMe      bool                     `json:"show_readme"`
		Note            string                   `json:"note" binding:"omitempty,max=100"`
	}
	ShareCreateParamCtx struct{}

	BatchDeleteShareService struct {
		ShareIDs []string `json:"ids" binding:"required"`
	}
	BatchDeleteParamCtx struct{}
)

func (service *BatchDeleteShareService) Delete(c *gin.Context) error {
	dep := dependency.FromContext(c)
	uid := inventory.UserIDFromContext(c)
	shareClient := dep.ShareClient()

	var ids []int

	for _, v := range service.ShareIDs {
		id, err := dep.HashIDEncoder().Decode(v, hashid.ShareID)
		if err != nil {
			return fmt.Errorf("failed to decode hash id %q: %w", v, err)
		}

		ids = append(ids, id)
	}

	if err := shareClient.DeleteBatchByUserID(c, uid, ids); err != nil {
		return serializer.NewError(serializer.CodeDBError, "Failed to delete shares", err)
	}

	return nil
}

// Upsert 创建或更新分享
func (service *ShareCreateService) Upsert(c *gin.Context, existed int) (string, error) {
	dep := dependency.FromContext(c)
	user := inventory.UserFromContext(c)
	m := manager.NewFileManager(dep, user)
	defer m.Recycle()

	if !inventory.ValidRules(user, service.Access, dep.HashIDEncoder()) {
		return "", serializer.NewError(serializer.CodeNoPermissionErr, "分享权限不符合用户组设置", nil)
	}
	// Check group permission for creating share link
	if !user.Edges.Group.Permissions.Enabled(int(types.GroupPermissionShare)) {
		return "", serializer.NewError(serializer.CodeGroupNotAllowed, "Group permission denied", nil)
	}

	uri, err := fs.NewUriFromString(service.Uri)
	if err != nil {
		return "", serializer.NewError(serializer.CodeParamErr, "unknown uri", err)
	}

	var expires *time.Time
	if service.Expire > 0 {
		expires = new(time.Time)
		*expires = time.Now().Add(time.Duration(service.Expire) * time.Second)
	}

	ctx, err := service.FileID.Bind(c, dep.HashIDEncoder(), uri)
	if err != nil {
		return "", err
	}
	share, err := m.CreateOrUpdateShare(ctx, uri, &manager.CreateShareArgs{
		IsPrivate:       service.IsPrivate,
		Password:        service.Password,
		RemainDownloads: service.RemainDownloads,
		KeepDownloads:   service.KeepDownloads,
		KeepExpire:      service.KeepExpire,
		Expire:          expires,
		ExistedShareID:  existed,
		ShareView:       service.ShareView,
		Access:          service.Access,
		Price:           service.Price,
		ShowReadMe:      service.ShowReadMe,
		Note:            service.Note,
	})
	if err != nil {
		return "", err
	}

	base := dep.SettingProvider().SiteURL(c)
	return explorer.BuildShareLink(share, dep.HashIDEncoder(), base, true), nil
}

func DeleteShare(c *gin.Context, shareId int) error {
	dep := dependency.FromContext(c)
	user := inventory.UserFromContext(c)
	shareClient := dep.ShareClient()

	ctx := context.WithValue(c, inventory.LoadShareFile{}, true)
	var (
		share *ent.Share
		err   error
	)
	if user.Edges.Group.Permissions.Enabled(int(types.GroupPermissionIsAdmin)) {
		share, err = shareClient.GetByID(ctx, shareId)
	} else {
		share, err = shareClient.GetByIDUser(ctx, shareId, user.ID)
	}
	if err != nil {
		return serializer.NewError(serializer.CodeNotFound, "share not found", err)
	}

	if err := shareClient.Delete(c, share.ID); err != nil {
		return serializer.NewError(serializer.CodeDBError, "Failed to delete share", err)
	}

	return nil
}

const maxCredits int64 = 1<<53 - 1

// Only whole points are credited. The upper bound on the share price keeps
// the multiplication exact even for a 100 percent payout.
func awardSeller(ctx context.Context, db *ent.Client, seller int, price int64, percent int) error {
	if seller <= 0 || price < 1 || price > 1000000000 || percent < 0 || percent > 100 {
		return errUnavailable
	}
	payout := price * int64(percent) / 100
	if payout == 0 {
		return nil
	}
	return db.User.UpdateOneID(seller).Where(user.CreditsLTE(maxCredits - payout)).AddCredits(payout).Exec(ctx)
}

// Purchase uses a conditional debit and a unique buyer/link pair to prevent duplicate charges.
func Purchase(c *gin.Context) error {
	d := dependency.FromContext(c)
	u := inventory.UserFromContext(c)
	var req purchaseRequest
	if c.ShouldBindJSON(&req) != nil {
		return serializer.NewError(serializer.CodeParamErr, "Invalid purchase", nil)
	}
	percent := d.SettingProvider().ShareSellerPercent(c)
	sc, tx, ctx, err := inventory.WithTx(c, d.ShareClient())
	if err != nil {
		return err
	}
	defer inventory.Rollback(tx)
	s, err := req.validate(ctx, sc, hashid.FromContext(c), u, d.HashIDEncoder())
	if err != nil {
		return err
	}
	db := sc.GetClient()
	if inventory.Purchased(ctx, sc, s.ID, u.ID) {
		return nil
	}
	if err = db.Purchase.Create().SetBuyer(u.ID).SetLink(s.ID).SetCost(req.Price).SetSellerPercent(percent).SetSeller(s.Edges.User.ID).Exec(ctx); err != nil {
		if ent.IsConstraintError(err) {
			return serializer.NewError(serializer.CodeParamErr, "已有支付请求，请刷新后查看", nil)
		}
		return err
	}
	n, err := db.User.Update().Where(user.ID(u.ID), user.CreditsGTE(req.Price)).AddCredits(-req.Price).Save(ctx)
	if err != nil {
		return err
	}
	if n != 1 {
		return serializer.NewError(serializer.CodeInsufficientCredit, "积分不足", nil)
	}
	if err = awardSeller(ctx, db, s.Edges.User.ID, req.Price, percent); err != nil {
		return err
	}
	inventory.NotifyAfterCommit(ctx, inventory.Change{Kind: inventory.ChangeReceived, OwnerID: u.ID})
	return inventory.Commit(tx)
}
