package explorer

import (
	"github.com/cloudreve/Cloudreve/v4/application/constants"
	"github.com/cloudreve/Cloudreve/v4/application/dependency"
	"github.com/cloudreve/Cloudreve/v4/inventory"
	"github.com/cloudreve/Cloudreve/v4/inventory/types"
	"github.com/cloudreve/Cloudreve/v4/pkg/filemanager/fs"
	"github.com/cloudreve/Cloudreve/v4/pkg/filemanager/fs/dbfs"
	"github.com/cloudreve/Cloudreve/v4/pkg/filemanager/manager"
	"github.com/cloudreve/Cloudreve/v4/pkg/filemanager/workflows"
	"github.com/cloudreve/Cloudreve/v4/pkg/hashid"
	"github.com/gin-gonic/gin"
)

type FileControls struct {
	URI    string            `json:"uri" binding:"required"`
	Access types.AccessRules `json:"access" binding:"max=100"`
	Policy string            `json:"policy"`
}

func (s *FileControls) Apply(c *gin.Context) (any, error) {
	d := dependency.FromContext(c)
	u := inventory.UserFromContext(c)
	uri, err := fs.NewUriFromString(s.URI)
	if err != nil || uri.FileSystem() != constants.FileSystemMy {
		return nil, fs.ErrOwnerOnly
	}
	m := manager.NewFileManager(d, u)
	defer m.Recycle()
	target, err := m.Get(c, uri, dbfs.WithFileEntities())
	if err != nil {
		return nil, err
	}
	if target.OwnerID() != u.ID || target.IsSymbolic() {
		return nil, fs.ErrOwnerOnly
	}
	h := d.HashIDEncoder()
	if c.Request.Method == "GET" {
		g := u.Edges.Group
		ids := []int{g.StoragePolicyID}
		if g.Settings != nil {
			ids = append(ids, g.Settings.PolicyIDs...)
		}
		policies := map[string]string{}
		for _, id := range ids {
			if p, e := d.StoragePolicyClient().GetPolicyByID(c, id); e == nil {
				policies[hashid.EncodePolicyID(h, id)] = p.Name
			}
		}
		result := gin.H{"policies": policies}
		if props := target.(*dbfs.File).Model.Props; props != nil {
			result["access"] = props.Access
			if props.PreferredPolicy > 0 {
				result["policy"] = hashid.EncodePolicyID(h, props.PreferredPolicy)
			}
		}
		return result, nil
	}
	if s.Access != nil {
		if !inventory.ValidRules(u, s.Access) {
			return nil, fs.ErrOwnerOnly
		}
		return nil, m.PatchOwnerProps(c, uri, &types.FileProps{Access: s.Access})
	}
	id := -1
	if s.Policy != "" {
		id, err = h.Decode(s.Policy, hashid.PolicyID)
		if err != nil || !dbfs.AllowedPolicy(u.Edges.Group, id) {
			return nil, fs.ErrOwnerOnly
		}
	}
	if target.Type() != types.FileTypeFolder {
		return nil, fs.ErrNotSupportedAction
	}
	return nil, m.PatchOwnerProps(c, uri, &types.FileProps{PreferredPolicy: id})
}

type RelocateService struct {
	Src []string `json:"src" binding:"required,min=1,max=100,dive,required"`
	Dst string   `json:"dst_policy_id" binding:"required"`
}

func (s *RelocateService) Create(c *gin.Context) (*TaskResponse, error) {
	d := dependency.FromContext(c)
	u := inventory.UserFromContext(c)
	id, err := d.HashIDEncoder().Decode(s.Dst, hashid.PolicyID)
	if err != nil || !dbfs.AllowedPolicy(u.Edges.Group, id) || u.Edges.Group.Settings.DisableRelocation {
		return nil, fs.ErrOwnerOnly
	}
	policy, err := d.StoragePolicyClient().GetPolicyByID(c, id)
	if err != nil {
		return nil, err
	}
	t := workflows.NewRelocation(c, s.Src, policy)
	if err = d.IoIntenseQueue(c).QueueTask(c, t); err != nil {
		return nil, err
	}
	return BuildTaskResponse(t, nil, d.HashIDEncoder()), nil
}
