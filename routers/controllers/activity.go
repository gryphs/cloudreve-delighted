package controllers

import (
	"github.com/cloudreve/Cloudreve/v4/application/dependency"
	"github.com/cloudreve/Cloudreve/v4/ent"
	"github.com/cloudreve/Cloudreve/v4/ent/abusereport"
	"github.com/cloudreve/Cloudreve/v4/ent/activity"
	"github.com/cloudreve/Cloudreve/v4/inventory"
	"github.com/cloudreve/Cloudreve/v4/pkg/hashid"
	"github.com/cloudreve/Cloudreve/v4/pkg/serializer"
	"github.com/cloudreve/Cloudreve/v4/service/explorer"
	"github.com/gin-gonic/gin"
	"strconv"
)

func respond(c *gin.Context, data any, err error) {
	if err != nil {
		c.JSON(200, serializer.Err(c, err))
		return
	}
	c.JSON(200, serializer.Response{Data: data})
}

func Report(c *gin.Context) {
	var r struct {
		Kind   string `json:"kind" binding:"required,oneof=share user"`
		ID     string `json:"id" binding:"required,max=100"`
		Reason string `json:"reason" binding:"required,max=80"`
		Detail string `json:"detail" binding:"max=2000"`
	}
	d := dependency.FromContext(c)
	if c.ShouldBindJSON(&r) != nil {
		c.JSON(200, serializer.ParamErr(c, "举报信息无效", nil))
		return
	}
	kind := hashid.UserID
	if r.Kind == "share" {
		kind = hashid.ShareID
	}
	id, err := d.HashIDEncoder().Decode(r.ID, kind)
	if err == nil {
		if r.Kind == "share" {
			_, err = d.DBClient().Share.Get(c, id)
		} else {
			_, err = d.DBClient().User.Get(c, id)
		}
	}
	if err != nil {
		c.JSON(200, serializer.ParamErr(c, "举报对象不存在", nil))
		return
	}
	err = d.DBClient().AbuseReport.Create().SetActor(inventory.UserIDFromContext(c)).SetKind(r.Kind).SetTarget(id).SetReason(r.Reason).SetDetail(r.Detail).Exec(c)
	respond(c, nil, err)
}

func Reports(c *gin.Context) {
	db := dependency.FromContext(c).DBClient()
	offset, _ := strconv.Atoi(c.Query("offset"))
	rows, err := db.AbuseReport.Query().Order(ent.Asc(abusereport.FieldResolved), ent.Desc(abusereport.FieldID)).Limit(50).Offset(max(0, offset)).All(c)
	respond(c, rows, err)
}
func Resolve(c *gin.Context) {
	id, err := strconv.Atoi(c.Param("id"))
	if err == nil {
		err = dependency.FromContext(c).DBClient().AbuseReport.UpdateOneID(id).SetResolved(true).Exec(c)
	}
	respond(c, nil, err)
}
func Activities(c *gin.Context) {
	d := dependency.FromContext(c)
	q := d.DBClient().Activity.Query().Order(ent.Desc(activity.FieldID)).Limit(50)
	if c.Param("file") != "" {
		id, err := d.HashIDEncoder().Decode(c.Param("file"), hashid.FileID)
		file, e := d.DBClient().File.Get(c, id)
		if err != nil || e != nil || file.OwnerID != inventory.UserIDFromContext(c) {
			c.JSON(200, serializer.ErrWithDetails(c, serializer.CodeNoPermissionErr, "无权访问", nil))
			return
		}
		q.Where(activity.Target(id)).Select(activity.FieldID, activity.FieldCreatedAt, activity.FieldActor, activity.FieldAction, activity.FieldStatus)
	}
	if before, _ := strconv.Atoi(c.Query("before")); before > 0 {
		q.Where(activity.IDLT(before))
	}
	if action := c.Query("action"); action != "" {
		q.Where(activity.ActionContains(action))
	}
	rows, err := q.All(c)
	respond(c, rows, err)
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
