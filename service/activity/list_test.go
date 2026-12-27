package activity

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"
	"time"

	"github.com/cloudreve/Cloudreve/v4/application/dependency"
	"github.com/cloudreve/Cloudreve/v4/ent"
	_ "github.com/cloudreve/Cloudreve/v4/ent/runtime"
	"github.com/cloudreve/Cloudreve/v4/inventory"
	"github.com/cloudreve/Cloudreve/v4/pkg/boolset"
	"github.com/cloudreve/Cloudreve/v4/pkg/hashid"
	"github.com/cloudreve/Cloudreve/v4/pkg/util"
	"github.com/gin-gonic/gin"
	"github.com/stretchr/testify/require"
)

type listFixture struct {
	db  *ent.Client
	dep dependency.Dep
}

func newListFixture(t *testing.T) listFixture {
	t.Helper()
	ctx := context.Background()
	db, err := ent.Open("sqlite3", fmt.Sprintf("file:activity-%d?mode=memory&cache=shared", time.Now().UnixNano()))
	require.NoError(t, err)
	t.Cleanup(func() { require.NoError(t, db.Close()) })
	require.NoError(t, db.Schema.Create(ctx))
	group := db.Group.Create().SetName("test").SetPermissions(&boolset.BooleanSet{}).SaveX(ctx)
	for _, nick := range []string{"Alice", "Bob", "Reviewer"} {
		db.User.Create().SetEmail(nick + "@example.org").SetNick(nick).SetGroupID(group.ID).SaveX(ctx)
	}
	f := db.File.Create().SetOwnerID(1).SetType(0).SetName("Quarterly budget.pdf").SaveX(ctx)
	db.Share.Create().SetUserID(1).SetFileID(f.ID).SaveX(ctx)
	encoder, err := hashid.New("activity-test")
	require.NoError(t, err)
	return listFixture{db, dependency.NewDependency(dependency.WithDbClient(db), dependency.WithHashIDEncoder(encoder))}
}

func (f listFixture) request(query string) *gin.Context {
	c, engine := gin.CreateTestContext(httptest.NewRecorder())
	engine.ContextWithFallback = true
	c.Request = httptest.NewRequest("GET", "/?"+query, nil)
	util.WithValue(c, dependency.DepCtx{}, f.dep)
	util.WithValue(c, inventory.UserIDCtx{}, 3)
	return c
}

func TestEventPage(t *testing.T) {
	f := newListFixture(t)
	start := time.Date(2026, 1, 1, 0, 0, 0, 0, time.Local)
	add := func(when time.Time, actor, target, status int, action string) {
		f.db.Activity.Create().SetCreatedAt(when).SetActor(actor).SetTarget(target).SetStatus(status).
			SetAction(action).SetIP("2001:db8::1").SetAgent("TestBrowser").SetCorrelationID("trace-A").SaveX(t.Context())
	}
	add(start, 1, 1, 0, "create")
	add(start.Add(time.Hour), 0, 0, 403, "POST /api/v4/session/token")
	add(start.Add(24*time.Hour), 2, 0, 40001, "share_update")
	page, err := EventPage(f.request("page=1&page_size=2"))
	require.NoError(t, err)
	require.Equal(t, map[string]int{"all": 3, "success": 1, "failed": 2}, page.Counts)
	require.Equal(t, 3, page.Pagination.TotalItems)
	require.Len(t, page.Items, 2)
	require.Equal(t, 3, page.Items[0].ID)
	require.Nil(t, page.Items[1].ActorUser)
	add(start.Add(25*time.Hour), 2, 0, 0, "share")
	next, err := EventPage(f.request(fmt.Sprintf("page=2&page_size=2&snapshot=%d", page.Snapshot)))
	require.NoError(t, err)
	require.Len(t, next.Items, 1)
	require.Equal(t, 1, next.Items[0].ID)
	require.Equal(t, "Alice", next.Items[0].ActorUser.Nickname)
	require.Equal(t, "Quarterly budget.pdf", next.Items[0].File.Name)

	for query, ids := range map[string][]int{
		"status=failed&actor=0":           {2},
		"status=success&actor=1&target=1": {1},
		"action=share":                    {4},
		"q=" + url.QueryEscape("创建") + "&match_action=create": {1},
		"q=Alice":                            {1},
		"q=budGET":                           {1},
		"q=40001":                            {3},
		"q=%232":                             {2},
		"code=0":                             {4, 1},
		"code=403":                           {2},
		"q=trace-a&ip=db8&status=failed":     {3, 2},
		"q=TestBrowser&correlation_id=TRACE": {4, 3, 2, 1},
		"q=" + hashid.EncodeFileID(f.dep.HashIDEncoder(), 1): {1},
		"q=example.org": {},
		"q=%25":         {},
		"order_by=created_at&order_direction=asc": {1, 2, 3, 4},
		"from=" + url.QueryEscape(start.UTC().Format(time.RFC3339)) +
			"&until=" + url.QueryEscape(start.Add(24*time.Hour).UTC().Format(time.RFC3339)): {2, 1},
	} {
		result, err := EventPage(f.request("page=1&" + query))
		require.NoError(t, err, query)
		require.Len(t, result.Items, len(ids), query)
		for i, id := range ids {
			require.Equal(t, id, result.Items[i].ID, query)
		}
	}
}

func TestReportPage(t *testing.T) {
	f := newListFixture(t)
	f.db.AbuseReport.Create().SetActor(0).SetKind("share").SetTarget(1).SetReason("Spam").
		SetDetail("Long description").SaveX(t.Context())
	f.db.AbuseReport.Create().SetActor(1).SetKind("user").SetTarget(2).SetReason("Other").
		SetDetail("Something else").SaveX(t.Context())
	c := f.request("")
	c.Params = gin.Params{{Key: "id", Value: "2"}}
	require.NoError(t, Resolve(c))
	page, err := ReportPage(f.request("page=1"))
	require.NoError(t, err)
	require.Equal(t, map[string]int{"all": 2, "pending": 1, "resolved": 1}, page.Counts)
	require.Len(t, page.Items, 2)
	require.Equal(t, 1, page.Items[0].ID, "pending first")
	require.Equal(t, "Quarterly budget.pdf", page.Items[0].File.Name)
	require.Equal(t, "Reviewer", page.Items[1].Resolver.Nickname)
	require.Equal(t, "Bob", page.Items[1].TargetUser.Nickname)
	payload, err := json.Marshal(page)
	require.NoError(t, err)
	require.NotContains(t, string(payload), "example.org")

	for query, id := range map[string]int{
		"status=pending":                1,
		"q=Quarterly&kind=share":        1,
		"reason=spam&actor=0":           1,
		"q=description":                 1,
		"q=%231":                        1,
		"q=" + page.Items[0].TargetHash: 1,
		"q=alice&target=2&actor=1":      2,
		"q=bob&kind=user":               2,
		"q=reviewer&resolved_by=3":      2,
		"q=" + page.Items[1].TargetHash: 2,
	} {
		result, err := ReportPage(f.request("page=1&" + query))
		require.NoError(t, err, query)
		require.Len(t, result.Items, 1, query)
		require.Equal(t, id, result.Items[0].ID, query)
	}
	resolved, err := ReportPage(f.request("page=999&page_size=1&status=resolved"))
	require.NoError(t, err)
	require.Equal(t, 1, resolved.Pagination.Page)
	require.Equal(t, 1, resolved.Pagination.TotalItems)
	require.Equal(t, 1, resolved.Counts["pending"])
	f.db.Share.DeleteOneID(1).ExecX(t.Context())
	deleted, err := ReportPage(f.request("page=1&kind=share"))
	require.NoError(t, err)
	require.Nil(t, deleted.Items[0].File)
	require.NotEmpty(t, deleted.Items[0].TargetHash)
	noMatch, err := ReportPage(f.request("page=1&q=Quarterly"))
	require.NoError(t, err)
	require.Empty(t, noMatch.Items)
}

func TestEventIPFilter(t *testing.T) {
	f := newListFixture(t)
	for _, ip := range []string{"192.0.2.1", "192.0.2.10", "2001:db8::1", "2001:db8::10"} {
		f.db.Activity.Create().SetActor(1).SetStatus(0).SetAction("create").SetIP(ip).SetAgent("").SaveX(t.Context())
	}
	for filter, count := range map[string]int{"192.0.2.1": 1, "192.0.2.": 2, "2001:DB8::1": 1, "db8": 2} {
		page, err := EventPage(f.request("page=1&ip=" + url.QueryEscape(filter)))
		require.NoError(t, err, filter)
		require.Len(t, page.Items, count, filter)
	}
}

func TestInvalidPageOptions(t *testing.T) {
	f := newListFixture(t)
	for _, query := range []string{"page=0", "page=1&page_size=101", "page=1&actor=-1", "page=2&order_by=bad",
		"page=1&status=bad", "page=1&order_direction=down", "page=1&from=bad", "page=1&q=" + strings.Repeat("x", 181),
		"page=1&from=2026-02-01T00:00:00Z&until=2026-01-01T00:00:00Z"} {
		_, err := EventPage(f.request(query))
		require.Error(t, err, query)
		_, err = ReportPage(f.request(query))
		require.Error(t, err, query)
	}
}

func TestReportPageOrdering(t *testing.T) {
	f := newListFixture(t)
	for id := 1; id <= 7; id++ {
		f.db.AbuseReport.Create().SetActor(1).SetKind("user").SetTarget(2).
			SetReason("Spam").SetDetail("").SetResolved(id%2 == 1).SaveX(t.Context())
	}
	for query, ids := range map[string][]int{
		"page=1":                        {6, 4},
		"page=2":                        {2, 7}, // Crosses from pending to resolved.
		"page=3":                        {5, 3},
		"page=4":                        {1},
		"page=2&order_direction=desc":   {3, 1},
		"page=2&order_by=id":            {3, 4},
		"page=2&status=resolved":        {3, 1},
		"page=2&status=pending":         {2},
		"page=2&status=pending&actor=2": {},
	} {
		result, err := ReportPage(f.request(query + "&page_size=2"))
		require.NoError(t, err, query)
		require.NotNil(t, result.Items, query)
		require.Len(t, result.Items, len(ids), query)
		for i, id := range ids {
			require.Equal(t, id, result.Items[i].ID, query)
		}
	}
}
