package workflows

import (
	"context"
	"encoding/json"
	"fmt"
	"math"

	"github.com/cloudreve/Cloudreve/v4/application/constants"
	"github.com/cloudreve/Cloudreve/v4/application/dependency"
	"github.com/cloudreve/Cloudreve/v4/ent"
	"github.com/cloudreve/Cloudreve/v4/ent/task"
	"github.com/cloudreve/Cloudreve/v4/inventory"
	"github.com/cloudreve/Cloudreve/v4/inventory/types"
	"github.com/cloudreve/Cloudreve/v4/pkg/filemanager/fs"
	"github.com/cloudreve/Cloudreve/v4/pkg/filemanager/fs/dbfs"
	"github.com/cloudreve/Cloudreve/v4/pkg/filemanager/manager"
	"github.com/cloudreve/Cloudreve/v4/pkg/hashid"
	"github.com/cloudreve/Cloudreve/v4/pkg/logging"
	"github.com/cloudreve/Cloudreve/v4/pkg/queue"
)

type relocation struct {
	Paths  []string `json:"src"`
	Policy int      `json:"policy"`
	Name   string   `json:"name"`
	Phase  string   `json:"phase"`
}
type relocateTask struct {
	*queue.DBTask
	progress queue.Progress
}

func init() {
	queue.RegisterResumableTaskFactory(queue.RelocateTaskType, func(t *ent.Task) queue.Task { return &relocateTask{DBTask: &queue.DBTask{Task: t}} })
}

func NewRelocation(ctx context.Context, paths []string, policy *ent.StoragePolicy) queue.Task {
	raw, _ := json.Marshal(relocation{Paths: paths, Policy: policy.ID, Name: policy.Name})
	return &relocateTask{DBTask: &queue.DBTask{DirectOwner: inventory.UserFromContext(ctx), Task: &ent.Task{Type: queue.RelocateTaskType, CorrelationID: logging.CorrelationID(ctx), PrivateState: string(raw), PublicState: &types.TaskPublicState{}}}}
}
func (t *relocateTask) Summarize(h hashid.Encoder) *queue.Summary {
	var state relocation
	if json.Unmarshal([]byte(t.State()), &state) != nil {
		return nil
	}
	return &queue.Summary{Phase: state.Phase, Props: map[string]any{SummaryKeySrcMultiple: state.Paths, SummaryKeySrcDstPolicyID: hashid.EncodePolicyID(h, state.Policy), "policy_name": state.Name}}
}
func (t *relocateTask) Progress(context.Context) queue.Progresses {
	t.Lock()
	defer t.Unlock()
	p := t.progress
	return queue.Progresses{"relocate": &p}
}
func (t *relocateTask) phase(s relocation, phase string) {
	s.Phase = phase
	raw, _ := json.Marshal(s)
	t.Lock()
	defer t.Unlock()
	t.Task.PrivateState = string(raw)
}
func (t *relocateTask) Do(ctx context.Context) (task.Status, error) {
	var s relocation
	if err := json.Unmarshal([]byte(t.State()), &s); err != nil {
		return task.StatusError, err
	}
	d := dependency.FromContext(ctx)
	u, err := d.UserClient().GetLoginUserByID(ctx, t.Owner().ID)
	if err != nil || !dbfs.AllowedPolicy(u.Edges.Group, s.Policy) || u.Edges.Group.Settings == nil || u.Edges.Group.Settings.DisableRelocation {
		return task.StatusError, fs.ErrOwnerOnly
	}
	ctx = context.WithValue(ctx, inventory.UserCtx{}, u)
	m := manager.NewFileManager(d, u)
	defer m.Recycle()
	type item struct {
		uri         string
		id, version int
	}
	var files []item
	seen := map[int]bool{}
	target, err := d.StoragePolicyClient().GetPolicyByID(ctx, s.Policy)
	if err != nil {
		return task.StatusError, err
	}
	destinations := map[int]bool{s.Policy: true}
	if target.Type == "load_balance" {
		if target.Settings == nil || len(target.Settings.Children) == 0 {
			return task.StatusError, fmt.Errorf("no child policies")
		}
		for _, child := range target.Settings.Children {
			destinations[child.ID] = true
		}
	}
	for _, raw := range s.Paths {
		uri, err := fs.NewUriFromString(raw)
		if err != nil || uri.FileSystem() != constants.FileSystemMy {
			return task.StatusError, fs.ErrOwnerOnly
		}
		err = m.Walk(ctx, uri, math.MaxInt32, func(f fs.File, _ int) error {
			if f.OwnerID() != u.ID {
				return fs.ErrOwnerOnly
			}
			if seen[f.ID()] || f.IsSymbolic() || f.Type() != types.FileTypeFile || f.PrimaryEntityID() == 0 || destinations[f.PolicyID()] {
				return nil
			}
			seen[f.ID()] = true
			if len(files) >= max(u.Edges.Group.Settings.MaxWalkedFiles, 1) {
				return fmt.Errorf("too many files")
			}
			files = append(files, item{f.Uri(false).String(), f.ID(), f.PrimaryEntityID()})
			return nil
		})
		if err != nil {
			return task.StatusError, err
		}
	}
	t.phase(s, "transfer")
	t.Lock()
	t.progress = queue.Progress{Total: int64(len(files))}
	t.Unlock()
	ctx = context.WithValue(ctx, dbfs.TransferPolicy{}, s.Policy)
	for _, file := range files {
		if err := ctx.Err(); err != nil {
			return task.StatusError, err
		}
		uri, err := fs.NewUriFromString(file.uri)
		if err != nil {
			return task.StatusError, err
		}
		current, err := m.Get(ctx, uri, dbfs.WithFileEntities())
		if err != nil || current.OwnerID() != u.ID || current.ID() != file.id || current.PrimaryEntityID() != file.version {
			return task.StatusError, fs.ErrStaleVersion
		}
		src, err := m.GetEntitySource(ctx, file.version)
		if err != nil {
			return task.StatusError, err
		}
		// Preserve modification time while changing the physical storage.
		modified := current.UpdatedAt()
		_, err = m.Update(ctx, &fs.UploadRequest{
			Props: &fs.UploadProps{
				Uri:             uri,
				PreviousVersion: hashid.EncodeEntityID(d.HashIDEncoder(), file.version),
				Size:            current.Size(),
				LastModified:    &modified,
			},
			File: src,
			Mode: fs.ModeOverwrite,
		})
		src.Close()
		if err != nil {
			return task.StatusError, err
		}
		t.Lock()
		t.progress.Current++
		t.Unlock()
	}
	t.phase(s, "finish")
	return task.StatusCompleted, nil
}
