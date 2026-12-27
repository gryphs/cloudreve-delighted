package explorer

import (
	"testing"

	"github.com/cloudreve/Cloudreve/v4/ent"
	"github.com/cloudreve/Cloudreve/v4/inventory"
	"github.com/cloudreve/Cloudreve/v4/inventory/types"
	"github.com/cloudreve/Cloudreve/v4/pkg/boolset"
	"github.com/cloudreve/Cloudreve/v4/pkg/filemanager/fs"
	"github.com/cloudreve/Cloudreve/v4/pkg/filemanager/fs/dbfs"
	"github.com/cloudreve/Cloudreve/v4/pkg/hashid"
	"github.com/stretchr/testify/require"
)

func TestDiscussionFileCapabilities(t *testing.T) {
	ctx := t.Context()
	h, err := hashid.New("discussion-capabilities")
	require.NoError(t, err)
	owner := &ent.User{ID: 1}
	const comment = int(dbfs.NavigatorCapabilityComment)
	require.Equal(t, 25, comment)
	summary := func(id int, name string) *dbfs.File {
		return dbfs.OwnedFileSummary(owner, inventory.OwnedFile{
			File: &ent.File{ID: id, Name: name, Type: int(types.FileTypeFile), OwnerID: owner.ID},
			Path: []string{name},
		})
	}
	root, link, pending, file := summary(1, ""), summary(2, "shortcut"), summary(3, "pending"), summary(4, "budget")
	root.Model.Type = int(types.FileTypeFolder)
	link.Model.IsSymbolic = true
	pending.Model.Edges.Metadata = []*ent.Metadata{{Name: dbfs.MetadataUploadSessionID, Value: "upload"}}
	page := &fs.ListFileResult{
		Parent: root, Files: []fs.File{link, pending, file},
		Props: &fs.NavigatorProps{Capability: root.Capabilities()},
	}
	response := BuildListResponse(ctx, owner, root, page, h)
	require.False(t, response.Parent.Capability.Enabled(comment))
	require.False(t, response.Files[0].Capability.Enabled(comment))
	require.False(t, response.Files[1].Capability.Enabled(comment))
	require.True(t, response.Files[2].Capability.Enabled(comment))
	require.True(t, page.Props.Capability.Enabled(comment))
	require.False(t, BuildFileResponse(ctx, &ent.User{}, file, h, nil).Capability.Enabled(comment))
	require.True(t, BuildFileResponse(ctx, owner, file, h, nil).Capability.Enabled(comment))

	// A share root can allow comments while a descendant folder forbids
	// them. Its list and its own details must agree on the effective right.
	reader := &ent.User{ID: 2}
	folder := summary(5, "restricted")
	folder.Model.Type = int(types.FileTypeFolder)
	folder.Path[1], err = fs.NewUriFromString(fs.NewShareUri(hashid.EncodeShareID(h, 6), "protected") + "/restricted")
	require.NoError(t, err)
	file.Path[1] = folder.Path[1].Join(file.Name())
	folder.CapabilitiesBs, file.CapabilitiesBs = &boolset.BooleanSet{}, &boolset.BooleanSet{}
	page.Parent, page.Files = folder, []fs.File{file}
	response = BuildListResponse(ctx, reader, folder, page, h)
	require.False(t, response.Parent.Capability.Enabled(comment))
	require.False(t, response.Files[0].Capability.Enabled(comment))
	require.Equal(t, file.Path[1].String(), response.Files[0].Path)
	require.True(t, page.Props.Capability.Enabled(comment))
	require.False(t, BuildFileResponse(ctx, reader, file, h, nil).Capability.Enabled(comment))
}
