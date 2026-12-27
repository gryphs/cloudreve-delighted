// Package activity exposes paged, redacted activity and abuse records.
package activity

import (
	"context"
	"strconv"
	"strings"
	"time"

	"github.com/cloudreve/Cloudreve/v4/application/constants"
	"github.com/cloudreve/Cloudreve/v4/application/dependency"
	"github.com/cloudreve/Cloudreve/v4/ent"
	"github.com/cloudreve/Cloudreve/v4/ent/abusereport"
	"github.com/cloudreve/Cloudreve/v4/ent/activity"
	"github.com/cloudreve/Cloudreve/v4/ent/file"
	"github.com/cloudreve/Cloudreve/v4/ent/share"
	"github.com/cloudreve/Cloudreve/v4/ent/user"
	"github.com/cloudreve/Cloudreve/v4/inventory"
	"github.com/cloudreve/Cloudreve/v4/pkg/filemanager/fs"
	"github.com/cloudreve/Cloudreve/v4/pkg/filemanager/fs/dbfs"
	"github.com/cloudreve/Cloudreve/v4/pkg/filemanager/manager"
	"github.com/cloudreve/Cloudreve/v4/pkg/hashid"
	"github.com/cloudreve/Cloudreve/v4/pkg/serializer"
	"github.com/gin-gonic/gin"
)

const pageSize = 50

type actor struct {
	ID       string `json:"id"`
	Nickname string `json:"nickname"`
	Avatar   string `json:"avatar,omitempty"`
}

type fileRef struct {
	ID   string `json:"id"`
	Name string `json:"name"`
	Type int    `json:"type"`
}

type Event struct {
	*ent.Activity
	ActorUser *actor   `json:"actor_user,omitempty"`
	File      *fileRef `json:"file,omitempty"`
}

type Report struct {
	*ent.AbuseReport
	ActorUser  *actor   `json:"actor_user,omitempty"`
	Resolver   *actor   `json:"resolver,omitempty"`
	TargetHash string   `json:"target_hash"`
	TargetUser *actor   `json:"target_user,omitempty"`
	File       *fileRef `json:"file,omitempty"`
}

// Load the visible fields for an entire page in one query. Do not select
// credentials, private settings or email addresses even for administrators.
func actors(ctx context.Context, d dependency.Dep, ids []int) (map[int]*actor, error) {
	out := make(map[int]*actor)
	if len(ids) == 0 {
		return out, nil
	}
	rows, err := d.DBClient().User.Query().Where(user.IDIn(ids...)).Select(user.FieldID, user.FieldNick, user.FieldAvatar).All(ctx)
	if err != nil {
		return nil, err
	}
	for _, u := range rows {
		out[u.ID] = &actor{ID: hashid.EncodeUserID(d.HashIDEncoder(), u.ID), Nickname: u.Nick, Avatar: u.Avatar}
	}
	return out, nil
}

func fileInfo(h hashid.Encoder, f *ent.File) *fileRef {
	if f == nil {
		return nil
	}
	return &fileRef{ID: hashid.EncodeFileID(h, f.ID), Name: f.Name, Type: f.Type}
}

// A collaborator must supply a live, writable share URI pointing to the same
// file. A file hash alone never grants access to the owner's audit history.
func canReadActivity(c *gin.Context, d dependency.Dep, id int) bool {
	u := inventory.UserFromContext(c)
	if u == nil || u.ID < 1 {
		return false
	}
	allowed, err := d.DBClient().File.Query().Where(file.ID(id), file.OwnerID(u.ID)).Exist(c)
	if err != nil || allowed {
		return allowed && err == nil
	}
	raw := c.Query("uri")
	if raw == "" {
		return false
	}
	uri, err := fs.NewUriFromString(raw)
	if err != nil || uri.FileSystem() != constants.FileSystemShare || uri.PathTrimmed() == "" {
		return false
	}
	m := manager.NewFileManager(d, u)
	defer m.Recycle()
	target, err := m.Get(c, uri)
	return err == nil && target.ID() == id && target.Capabilities() != nil && target.Capabilities().Enabled(int(dbfs.NavigatorCapabilityRenameFile))
}

func Events(c *gin.Context) ([]Event, error) {
	d := dependency.FromContext(c)
	q := d.DBClient().Activity.Query().Order(ent.Desc(activity.FieldID)).Limit(pageSize)
	personal := c.Param("file") != ""
	if personal {
		id, err := d.HashIDEncoder().Decode(c.Param("file"), hashid.FileID)
		if err != nil {
			return nil, serializer.NewError(serializer.CodeNoPermissionErr, "无权访问", nil)
		}
		if !canReadActivity(c, d, id) {
			return nil, serializer.NewError(serializer.CodeNoPermissionErr, "无权访问", nil)
		}
		q.Where(activity.Target(id)).Select(activity.FieldID, activity.FieldCreatedAt, activity.FieldActor, activity.FieldAction, activity.FieldStatus)
	}
	if before, _ := strconv.Atoi(c.Query("before")); before > 0 {
		q.Where(activity.IDLT(before))
	}
	if action := strings.TrimSpace(c.Query("action")); action != "" {
		if len(action) > 180 {
			return nil, serializer.NewError(serializer.CodeParamErr, "筛选条件过长", nil)
		}
		if personal {
			q.Where(activity.ActionEQ(action))
		} else {
			q.Where(activity.ActionContains(action))
		}
	}
	rows, err := q.All(c)
	if err != nil {
		return nil, err
	}
	return enrichEvents(c, d, rows, personal)
}

func enrichEvents(c context.Context, d dependency.Dep, rows []*ent.Activity, personal bool) ([]Event, error) {
	var uids, files []int
	for _, row := range rows {
		if row.Actor > 0 {
			uids = append(uids, row.Actor)
		}
		if !personal && row.Target > 0 {
			files = append(files, row.Target)
		}
	}
	users, err := actors(c, d, uids)
	if err != nil {
		return nil, err
	}
	names := map[int]*fileRef{}
	if len(files) > 0 {
		matches, err := d.DBClient().File.Query().Where(file.IDIn(files...)).Select(file.FieldID, file.FieldName, file.FieldType).All(c)
		if err != nil {
			return nil, err
		}
		for _, f := range matches {
			names[f.ID] = fileInfo(d.HashIDEncoder(), f)
		}
	}
	result := make([]Event, 0, len(rows))
	for _, r := range rows {
		e := Event{Activity: r, ActorUser: users[r.Actor], File: names[r.Target]}
		if personal {
			r.Actor = 0
		}
		result = append(result, e)
	}
	return result, nil
}

// Logins returns only successful first-party sign-ins belonging to the caller.
func Logins(c *gin.Context) ([]*ent.Activity, error) {
	uid := inventory.UserIDFromContext(c)
	if uid <= 0 {
		return nil, serializer.NewError(serializer.CodeNoPermissionErr, "Sign in required", nil)
	}
	return dependency.FromContext(c).DBClient().Activity.Query().
		Where(activity.Actor(uid), activity.Status(0),
			activity.ActionIn("login_password", "login_passkey", "login_2fa", "login_oidc")).
		Select(activity.FieldID, activity.FieldCreatedAt, activity.FieldAction, activity.FieldAgent, activity.FieldIP).
		Order(ent.Desc(activity.FieldID)).Limit(20).All(c)
}

type SubmitReport struct {
	Kind   string `json:"kind" binding:"required,oneof=share user"`
	ID     string `json:"id" binding:"required,max=100"`
	Reason string `json:"reason" binding:"required,max=80"`
	Detail string `json:"detail" binding:"max=2000"`
}

func (r SubmitReport) Save(c *gin.Context) error {
	d := dependency.FromContext(c)
	if strings.TrimSpace(r.Reason) == "" {
		return serializer.NewError(serializer.CodeParamErr, "举报原因不能为空", nil)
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
		return serializer.NewError(serializer.CodeParamErr, "举报对象不存在", nil)
	}
	return d.DBClient().AbuseReport.Create().SetActor(inventory.UserIDFromContext(c)).SetKind(r.Kind).
		SetTarget(id).SetReason(strings.TrimSpace(r.Reason)).SetDetail(strings.TrimSpace(r.Detail)).Exec(c)
}

func Reports(c *gin.Context) ([]Report, error) {
	d := dependency.FromContext(c)
	db := d.DBClient()
	offset, _ := strconv.Atoi(c.Query("offset"))
	rows, err := db.AbuseReport.Query().Order(ent.Asc(abusereport.FieldResolved), ent.Desc(abusereport.FieldID)).Limit(pageSize).Offset(max(0, offset)).All(c)
	if err != nil {
		return nil, err
	}
	return enrichReports(c, d, rows)
}

func enrichReports(c context.Context, d dependency.Dep, rows []*ent.AbuseReport) ([]Report, error) {
	var uids, links []int
	for _, r := range rows {
		if r.Actor > 0 {
			uids = append(uids, r.Actor)
		}
		if r.ResolvedBy > 0 {
			uids = append(uids, r.ResolvedBy)
		}
		if r.Kind == "user" {
			uids = append(uids, r.Target)
		} else {
			links = append(links, r.Target)
		}
	}
	users, err := actors(c, d, uids)
	if err != nil {
		return nil, err
	}
	shares := map[int]*fileRef{}
	if len(links) > 0 {
		found, err := d.DBClient().Share.Query().Where(share.IDIn(links...)).Select(share.FieldID).WithFile(func(q *ent.FileQuery) {
			q.Select(file.FieldID, file.FieldName, file.FieldType)
		}).All(c)
		if err != nil {
			return nil, err
		}
		for _, s := range found {
			shares[s.ID] = fileInfo(d.HashIDEncoder(), s.Edges.File)
		}
	}
	result := make([]Report, 0, len(rows))
	for _, r := range rows {
		entry := Report{AbuseReport: r, ActorUser: users[r.Actor], Resolver: users[r.ResolvedBy]}
		if r.Kind == "user" {
			entry.TargetHash = hashid.EncodeUserID(d.HashIDEncoder(), r.Target)
			entry.TargetUser = users[r.Target]
		} else {
			entry.TargetHash = hashid.EncodeShareID(d.HashIDEncoder(), r.Target)
			entry.File = shares[r.Target]
		}
		result = append(result, entry)
	}
	return result, nil
}

func Resolve(c *gin.Context) error {
	id, err := strconv.Atoi(c.Param("id"))
	if err != nil || id < 1 {
		return serializer.NewError(serializer.CodeParamErr, "举报 ID 无效", nil)
	}
	db := dependency.FromContext(c).DBClient()
	n, err := db.AbuseReport.Update().Where(abusereport.ID(id), abusereport.Resolved(false)).SetResolved(true).
		SetResolvedAt(time.Now()).SetResolvedBy(inventory.UserIDFromContext(c)).Save(c)
	if err != nil {
		return err
	}
	if n == 0 {
		if _, err := db.AbuseReport.Get(c, id); err != nil {
			return serializer.NewError(serializer.CodeNotFound, "举报记录不存在", nil)
		}
	}
	return nil
}
