package inventory

import (
	"context"
	"strings"
	"testing"

	"entgo.io/ent/dialect"
	"entgo.io/ent/dialect/sql"
	"github.com/cloudreve/Cloudreve/v4/ent"
	"github.com/stretchr/testify/require"
)

// Inspect actual Ent statements with their bound arguments.
type workspacePlanDriver struct {
	dialect.Driver
	t     *testing.T
	plans map[string]string
}

func (d *workspacePlanDriver) Query(ctx context.Context, query string, args, result any) error {
	if strings.Contains(query, "FROM `files`") {
		rows := &sql.Rows{}
		require.NoError(d.t, d.Driver.Query(ctx, "EXPLAIN QUERY PLAN "+query, args, rows))
		var details []string
		for rows.Next() {
			var a, b, c int
			var detail string
			require.NoError(d.t, rows.Scan(&a, &b, &c, &detail))
			details = append(details, detail)
		}
		require.NoError(d.t, rows.Err())
		require.NoError(d.t, rows.Close())
		d.plans[query] = strings.Join(details, "\n")
	}
	return d.Driver.Query(ctx, query, args, result)
}

func TestWorkspaceSQLiteLookupPlans(t *testing.T) {
	// No ANALYZE. The default planner may favor owner/type even with up
	// to a hundred explicit IDs and no reason to scan the entire account.
	f := newFileSearchFixture(t)
	driver := &workspacePlanDriver{Driver: f.driver, t: t, plans: map[string]string{}}
	w := NewWorkspace(ent.NewClient(ent.Driver(driver)), f.owner, f.files.hasher)
	items, _, err := w.List(t.Context(), WorkspaceLargest, "", "", WorkspaceLimit)
	require.NoError(t, err)
	require.Greater(t, len(items), 64)
	ids := make([]int, 40)
	for i := range ids {
		ids[i] = items[i].File.ID
	}
	require.NoError(t, w.Update(t.Context(), ids, WorkspaceStarred, true))
	stars, page, err := w.List(t.Context(), WorkspaceStarred, "", "", 30)
	require.NoError(t, err)
	require.Len(t, stars, 30)
	require.NotEmpty(t, page.NextPageToken)
	var ordered, parents, history bool
	var filePlans int
	for query, plan := range driver.plans {
		if strings.Contains(query, "ORDER BY") {
			require.Contains(t, plan, "file_owner_id_type_size_id", query)
			require.NotContains(t, plan, "TEMP B-TREE", query)
			ordered = true
			continue
		}
		require.Contains(t, plan, "SEARCH files USING INTEGER PRIMARY KEY", query)
		require.NotContains(t, plan, "file_owner_id_type_size_id", query)
		switch {
		case strings.Contains(query, "`file_entities`"):
			require.Contains(t, plan, "(file_id=?)", query)
			history = true
		case strings.Contains(query, "`metadata`"):
			require.Contains(t, plan, "metadata_file_id_name", query)
			require.NotContains(t, plan, "SCAN metadata", query)
			filePlans++
		default:
			parents = true
		}
	}
	require.GreaterOrEqual(t, filePlans, 2, "expect both a 31-ID star lookup and the longer size view")
	require.True(t, ordered && parents && history, "expected ranked candidates, ancestry and per-page history")
}
