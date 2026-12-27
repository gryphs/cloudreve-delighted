package controllers

import (
	"github.com/cloudreve/Cloudreve/v4/pkg/serializer"
	"github.com/cloudreve/Cloudreve/v4/service/activity"
	"github.com/cloudreve/Cloudreve/v4/service/explorer"
	"github.com/gin-gonic/gin"
)

func respond(c *gin.Context, data any, err error) {
	if err != nil {
		c.JSON(200, serializer.Err(c, err))
		return
	}
	c.JSON(200, serializer.Response{Data: data})
}

func Report(c *gin.Context) {
	var r activity.SubmitReport
	if c.ShouldBindJSON(&r) != nil {
		c.JSON(200, serializer.ParamErr(c, "举报信息无效", nil))
		return
	}
	respond(c, nil, r.Save(c))
}

func Reports(c *gin.Context) {
	if _, paged := c.GetQuery("page"); paged {
		result, err := activity.ReportPage(c)
		respond(c, result, err)
		return
	}
	rows, err := activity.Reports(c)
	respond(c, rows, err)
}

func Resolve(c *gin.Context) {
	respond(c, nil, activity.Resolve(c))
}

func RecentLogins(c *gin.Context) {
	rows, err := activity.Logins(c)
	respond(c, rows, err)
}

func Activities(c *gin.Context) {
	rows, err := activity.Events(c)
	respond(c, rows, err)
}

// Keep the cursor API for existing clients. File history always uses Activities
// and its per-file permission checks and restricted selection.
func AdminActivities(c *gin.Context) {
	if _, paged := c.GetQuery("page"); paged {
		result, err := activity.EventPage(c)
		respond(c, result, err)
		return
	}
	Activities(c)
}

func Relocate(c *gin.Context) {
	var s explorer.RelocateService
	if err := c.ShouldBindJSON(&s); err != nil {
		c.JSON(200, serializer.ParamErr(c, "Invalid relocation request", err))
		return
	}
	result, err := s.Create(c)
	respond(c, result, err)
}
