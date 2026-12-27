package controllers

import (
	"net/http"

	"github.com/cloudreve/Cloudreve/v4/pkg/serializer"
	"github.com/cloudreve/Cloudreve/v4/service/explorer"
	"github.com/gin-gonic/gin"
)

func ListWorkspace(c *gin.Context) {
	var req explorer.WorkspaceListService
	if c.ShouldBindQuery(&req) != nil {
		c.JSON(http.StatusOK, serializer.ParamErr(c, "Invalid workspace query", nil))
		return
	}
	result, err := req.List(c)
	respond(c, result, err)
}

func WorkspaceStorage(c *gin.Context) {
	result, err := explorer.WorkspaceStorage(c)
	respond(c, result, err)
}

func WorkspaceFile(c *gin.Context) {
	result, err := explorer.WorkspaceFile(c)
	respond(c, result, err)
}

func UpdateWorkspace(c *gin.Context) {
	c.Request.Body = http.MaxBytesReader(c.Writer, c.Request.Body, 64<<10)
	var req explorer.WorkspaceUpdateService
	if c.ShouldBindJSON(&req) != nil {
		c.JSON(http.StatusOK, serializer.ParamErr(c, "Invalid workspace update", nil))
		return
	}
	respond(c, nil, req.Update(c))
}

func ClearWorkspaceRecent(c *gin.Context) {
	respond(c, nil, explorer.ClearWorkspaceRecent(c))
}
