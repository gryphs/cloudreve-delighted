package controllers

import (
	"net/http"

	"github.com/cloudreve/Cloudreve/v4/pkg/serializer"
	"github.com/cloudreve/Cloudreve/v4/service/explorer"
	"github.com/gin-gonic/gin"
)

func bindComment(c *gin.Context, request any) bool {
	c.Header("Cache-Control", "private, no-store")
	c.Request.Body = http.MaxBytesReader(c.Writer, c.Request.Body, 128<<10)
	if c.ShouldBindJSON(request) != nil {
		c.JSON(http.StatusOK, serializer.ParamErr(c, "Invalid discussion request", nil))
		return false
	}
	return true
}

func ListComments(c *gin.Context) {
	var req explorer.ListCommentsService
	if !bindComment(c, &req) {
		return
	}
	result, err := req.List(c)
	respond(c, result, err)
}

func CreateComment(c *gin.Context) {
	var req explorer.CreateCommentService
	if !bindComment(c, &req) {
		return
	}
	result, err := req.Create(c)
	respond(c, result, err)
}

func UpdateComment(c *gin.Context) {
	var req explorer.UpdateCommentService
	if !bindComment(c, &req) {
		return
	}
	result, err := req.Update(c)
	respond(c, result, err)
}

func DeleteComment(c *gin.Context) {
	var req explorer.CommentMutation
	if !bindComment(c, &req) {
		return
	}
	respond(c, nil, req.Delete(c))
}
