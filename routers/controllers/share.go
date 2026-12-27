package controllers

import (
	"github.com/cloudreve/Cloudreve/v4/pkg/hashid"
	"github.com/cloudreve/Cloudreve/v4/pkg/serializer"
	"github.com/cloudreve/Cloudreve/v4/service/share"
	"github.com/gin-gonic/gin"
	"io"
	"net/http"
)

// CreateShare 创建分享
func CreateShare(c *gin.Context) {
	service := ParametersFromContext[*share.ShareCreateService](c, share.ShareCreateParamCtx{})
	uri, err := service.Upsert(c, 0)
	if err != nil {
		c.JSON(200, serializer.Err(c, err))
		return
	}

	c.JSON(200, serializer.Response{Data: uri})
}

// EditShare 编辑分享
func EditShare(c *gin.Context) {
	service := ParametersFromContext[*share.ShareCreateService](c, share.ShareCreateParamCtx{})
	uri, err := service.Upsert(c, hashid.FromContext(c))
	if err != nil {
		c.JSON(200, serializer.Err(c, err))
		return
	}

	c.JSON(200, serializer.Response{Data: uri})
}

// GetShare 查看分享
func GetShare(c *gin.Context) {
	service := ParametersFromContext[*share.ShareInfoService](c, share.ShareInfoParamCtx{})
	info, err := service.Get(c)
	if err != nil {
		c.JSON(200, serializer.Err(c, err))
		return
	}

	c.JSON(200, serializer.Response{Data: info})
}

func ListReceivedShares(c *gin.Context) {
	c.Header("Cache-Control", "private, no-store")
	var req share.ReceivedShareService
	if err := c.ShouldBindQuery(&req); err != nil {
		c.JSON(http.StatusOK, serializer.ParamErr(c, "Invalid received share query", nil))
		return
	}
	result, err := req.List(c)
	respond(c, result, err)
}

// ListShare 列出分享
func ListShare(c *gin.Context) {
	service := ParametersFromContext[*share.ListShareService](c, share.ListShareParamCtx{})
	resp, err := service.List(c)
	if err != nil {
		c.JSON(200, serializer.Err(c, err))
		c.Abort()
		return
	}

	if resp != nil {
		c.JSON(200, serializer.Response{
			Data: resp,
		})
	}
}

// DeleteShare 删除分享
func DeleteShare(c *gin.Context) {
	err := share.DeleteShare(c, hashid.FromContext(c))
	if err != nil {
		c.JSON(200, serializer.Err(c, err))
		return
	}

	c.JSON(200, serializer.Response{})
}

func BatchDeleteShare(c *gin.Context) {
	service := ParametersFromContext[*share.BatchDeleteShareService](c, share.BatchDeleteParamCtx{})
	err := service.Delete(c)
	if err != nil {
		c.JSON(200, serializer.Err(c, err))
	}

	c.JSON(200, serializer.Response{})
}

func ShareRedirect(c *gin.Context) {
	service := ParametersFromContext[*share.ShortLinkRedirectService](c, share.ShortLinkRedirectParamCtx{})
	c.Redirect(http.StatusFound, service.RedirectTo(c))
}

func Checkout(c *gin.Context) {
	result, err := share.Checkout(c)
	respond(c, result, err)
}

func StripeWebhook(c *gin.Context) {
	raw, err := io.ReadAll(http.MaxBytesReader(c.Writer, c.Request.Body, 1048576))
	if err != nil {
		c.Status(http.StatusBadRequest)
		return
	}
	c.Status(share.StripeWebhook(c, raw))
}
