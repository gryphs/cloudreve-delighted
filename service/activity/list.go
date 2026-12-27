package activity

import (
	"net/netip"
	"strconv"
	"strings"
	"time"

	"entgo.io/ent/dialect/sql"
	"github.com/cloudreve/Cloudreve/v4/application/dependency"
	"github.com/cloudreve/Cloudreve/v4/ent"
	"github.com/cloudreve/Cloudreve/v4/ent/abusereport"
	"github.com/cloudreve/Cloudreve/v4/ent/activity"
	"github.com/cloudreve/Cloudreve/v4/ent/file"
	"github.com/cloudreve/Cloudreve/v4/ent/predicate"
	"github.com/cloudreve/Cloudreve/v4/ent/share"
	"github.com/cloudreve/Cloudreve/v4/ent/user"
	"github.com/cloudreve/Cloudreve/v4/inventory"
	"github.com/cloudreve/Cloudreve/v4/pkg/hashid"
	"github.com/cloudreve/Cloudreve/v4/pkg/serializer"
	"github.com/gin-gonic/gin"
)

type pageOptions struct {
	Page      int        `form:"page" binding:"min=1"`
	PageSize  int        `form:"page_size,default=25" binding:"min=1,max=100"`
	Direction string     `form:"order_direction" binding:"omitempty,oneof=asc desc"`
	Snapshot  int        `form:"snapshot" binding:"min=0"`
	Search    string     `form:"q" binding:"max=180"`
	Actor     *int       `form:"actor" binding:"omitempty,min=0"` // 0 selects guests.
	Target    int        `form:"target" binding:"min=0"`
	From      *time.Time `form:"from"`
	Until     *time.Time `form:"until"`
}

type eventOptions struct {
	pageOptions
	OrderBy       string `form:"order_by,default=id" binding:"oneof=id created_at action actor target ip status"`
	Status        string `form:"status,default=all" binding:"oneof=all success failed"`
	Code          *int   `form:"code" binding:"omitempty,min=0"`
	Action        string `form:"action" binding:"max=180"`
	IP            string `form:"ip" binding:"max=64"`
	CorrelationID string `form:"correlation_id" binding:"max=128"`
	// Translated event labels can match more than one raw action.
	MatchActions []string `form:"match_action" binding:"max=100,dive,max=180"`
}

type reportOptions struct {
	pageOptions
	OrderBy    string `form:"order_by,default=resolved" binding:"oneof=id created_at reason actor kind target resolved resolved_at"`
	Status     string `form:"status,default=all" binding:"oneof=all pending resolved"`
	Kind       string `form:"kind" binding:"omitempty,oneof=user share"`
	Reason     string `form:"reason" binding:"max=80"`
	ResolvedBy int    `form:"resolved_by" binding:"min=0"`
}

// Counts include all filters except the selected status. Snapshot is the highest
// matching ID, so a busy site can page through a stable set as new rows arrive.
type recordPage[T any] struct {
	Items      []T                         `json:"items"`
	Pagination inventory.PaginationResults `json:"pagination"`
	Counts     map[string]int              `json:"counts"`
	Snapshot   int                         `json:"snapshot"`
}

func (p *recordPage[T]) paginate(opts pageOptions, status string) int {
	total := p.Counts[status]
	last := max(1, (total+opts.PageSize-1)/opts.PageSize)
	p.Pagination = inventory.PaginationResults{
		Page: min(opts.Page, last), PageSize: opts.PageSize, TotalItems: total,
	}
	return (p.Pagination.Page - 1) * opts.PageSize
}

func (o pageOptions) invalidRange() bool {
	return o.From != nil && o.Until != nil && !o.From.Before(*o.Until)
}

// Activity and report records keep plain IDs. Use subqueries to match the
// current public names without loading a potentially unbounded list of IDs.
func nameMatches(field, term string) func(*sql.Selector) {
	return func(s *sql.Selector) {
		users := sql.Select(user.FieldID).From(sql.Table(user.Table)).
			Where(sql.And(sql.IsNull(user.FieldDeletedAt), sql.ContainsFold(user.FieldNick, term)))
		s.Where(sql.In(s.C(field), users))
	}
}

func fileMatches(field, term string, shared bool) func(*sql.Selector) {
	return func(s *sql.Selector) {
		ids := sql.Select(file.FieldID).From(sql.Table(file.Table)).Where(sql.ContainsFold(file.FieldName, term))
		if shared {
			ids = sql.Select(share.FieldID).From(sql.Table(share.Table)).
				Where(sql.And(sql.IsNull(share.FieldDeletedAt), sql.In(share.FileColumn, ids)))
		}
		s.Where(sql.In(s.C(field), ids))
	}
}

func eventSearch(h hashid.Encoder, term string, actions []string) predicate.Activity {
	if id, ok := recordID(term); ok {
		return activity.ID(id)
	}
	matches := []predicate.Activity{
		activity.ActionContainsFold(term), activity.IPContainsFold(term),
		activity.CorrelationIDContainsFold(term), activity.AgentContainsFold(term),
		nameMatches(activity.FieldActor, term), fileMatches(activity.FieldTarget, term, false),
	}
	if len(actions) > 0 {
		matches = append(matches, activity.ActionIn(actions...))
	}
	if id, err := strconv.Atoi(term); err == nil && id > 0 {
		matches = append(matches, activity.ID(id), activity.Actor(id), activity.Target(id), activity.Status(id))
	}
	if id, err := h.Decode(term, hashid.UserID); err == nil && id > 0 {
		matches = append(matches, activity.Actor(id))
	}
	if id, err := h.Decode(term, hashid.FileID); err == nil && id > 0 {
		matches = append(matches, activity.Target(id))
	}
	return activity.Or(matches...)
}

func reportSearch(h hashid.Encoder, term string) predicate.AbuseReport {
	if id, ok := recordID(term); ok {
		return abusereport.ID(id)
	}
	matches := []predicate.AbuseReport{
		abusereport.ReasonContainsFold(term), abusereport.DetailContainsFold(term),
		nameMatches(abusereport.FieldActor, term), nameMatches(abusereport.FieldResolvedBy, term),
		abusereport.And(abusereport.Kind("user"), nameMatches(abusereport.FieldTarget, term)),
		abusereport.And(abusereport.Kind("share"), fileMatches(abusereport.FieldTarget, term, true)),
	}
	if id, err := strconv.Atoi(term); err == nil && id > 0 {
		matches = append(matches, abusereport.ID(id), abusereport.Actor(id), abusereport.Target(id), abusereport.ResolvedBy(id))
	}
	if id, err := h.Decode(term, hashid.UserID); err == nil && id > 0 {
		matches = append(matches, abusereport.Actor(id), abusereport.ResolvedBy(id),
			abusereport.And(abusereport.Kind("user"), abusereport.Target(id)))
	}
	if id, err := h.Decode(term, hashid.ShareID); err == nil && id > 0 {
		matches = append(matches, abusereport.And(abusereport.Kind("share"), abusereport.Target(id)))
	}
	return abusereport.Or(matches...)
}

// A leading # distinguishes a record number from a user ID, file ID or code.
func recordID(term string) (int, bool) {
	raw, prefixed := strings.CutPrefix(term, "#")
	id, err := strconv.Atoi(raw)
	return id, prefixed && err == nil && id > 0
}

func EventPage(c *gin.Context) (*recordPage[Event], error) {
	var opts eventOptions
	if err := c.ShouldBindQuery(&opts); err != nil || opts.invalidRange() {
		return nil, serializer.NewError(serializer.CodeParamErr, "Invalid event filters", err)
	}
	d := dependency.FromContext(c)
	q := d.DBClient().Activity.Query()
	if opts.Snapshot != 0 {
		q.Where(activity.IDLTE(opts.Snapshot))
	}
	if opts.From != nil {
		q.Where(activity.CreatedAtGTE(opts.From.Local()))
	}
	if opts.Until != nil {
		q.Where(activity.CreatedAtLT(opts.Until.Local()))
	}
	if opts.Actor != nil {
		q.Where(activity.Actor(*opts.Actor))
	}
	if opts.Target != 0 {
		q.Where(activity.Target(opts.Target))
	}
	if opts.Action != "" {
		q.Where(activity.Action(opts.Action))
	}
	if opts.Code != nil {
		q.Where(activity.Status(*opts.Code))
	}
	if ip := strings.TrimSpace(opts.IP); ip != "" {
		// A drill-down from 192.0.2.1 must not include 192.0.2.10.
		if _, err := netip.ParseAddr(ip); err == nil {
			q.Where(activity.IPEqualFold(ip))
		} else {
			q.Where(activity.IPContainsFold(ip))
		}
	}
	if opts.CorrelationID != "" {
		q.Where(activity.CorrelationIDContainsFold(opts.CorrelationID))
	}
	if term := strings.TrimSpace(opts.Search); term != "" {
		q.Where(eventSearch(d.HashIDEncoder(), term, opts.MatchActions))
	}

	// A conditional count avoids sorting the entire audit log by result code.
	var totals []struct {
		Total   int
		Success int
		LastID  int `json:"last_id"`
	}
	if err := q.Clone().Aggregate(
		ent.As(ent.Count(), "total"),
		ent.As(ent.Max(activity.FieldID), "last_id"),
		func(s *sql.Selector) string {
			return "COUNT(CASE WHEN " + s.C(activity.FieldStatus) + " = 0 THEN 1 END) AS success"
		},
	).Scan(c, &totals); err != nil {
		return nil, err
	}
	stats := totals[0]
	page := &recordPage[Event]{
		Items:    []Event{},
		Counts:   map[string]int{"all": stats.Total, "success": stats.Success, "failed": stats.Total - stats.Success},
		Snapshot: stats.LastID,
	}
	offset := page.paginate(opts.pageOptions, opts.Status)
	if page.Pagination.TotalItems == 0 {
		return page, nil
	}
	switch opts.Status {
	case "success":
		q.Where(activity.Status(0))
	case "failed":
		q.Where(activity.StatusNEQ(0))
	}
	order := ent.Desc
	if opts.Direction == "asc" {
		order = ent.Asc
	}
	q.Order(order(opts.OrderBy))
	if opts.OrderBy != activity.FieldID {
		q.Order(ent.Desc(activity.FieldID))
	}
	rows, err := q.Where(activity.IDLTE(page.Snapshot)).Offset(offset).Limit(opts.PageSize).All(c)
	if err != nil {
		return nil, err
	}
	page.Items, err = enrichEvents(c, d, rows, false)
	return page, err
}

func ReportPage(c *gin.Context) (*recordPage[Report], error) {
	var opts reportOptions
	if err := c.ShouldBindQuery(&opts); err != nil || opts.invalidRange() {
		return nil, serializer.NewError(serializer.CodeParamErr, "Invalid report filters", err)
	}
	d := dependency.FromContext(c)
	q := d.DBClient().AbuseReport.Query()
	if opts.Snapshot != 0 {
		q.Where(abusereport.IDLTE(opts.Snapshot))
	}
	if opts.From != nil {
		q.Where(abusereport.CreatedAtGTE(opts.From.Local()))
	}
	if opts.Until != nil {
		q.Where(abusereport.CreatedAtLT(opts.Until.Local()))
	}
	if opts.Actor != nil {
		q.Where(abusereport.Actor(*opts.Actor))
	}
	if opts.Target != 0 {
		q.Where(abusereport.Target(opts.Target))
	}
	if opts.Kind != "" {
		q.Where(abusereport.Kind(opts.Kind))
	}
	if opts.Reason != "" {
		q.Where(abusereport.ReasonContainsFold(opts.Reason))
	}
	if opts.ResolvedBy != 0 {
		q.Where(abusereport.ResolvedBy(opts.ResolvedBy))
	}
	if term := strings.TrimSpace(opts.Search); term != "" {
		q.Where(reportSearch(d.HashIDEncoder(), term))
	}

	var groups []struct {
		Resolved bool
		Count    int
		LastID   int `json:"last_id"`
	}
	if err := q.Clone().GroupBy(abusereport.FieldResolved).
		Aggregate(ent.As(ent.Count(), "count"), ent.As(ent.Max(abusereport.FieldID), "last_id")).Scan(c, &groups); err != nil {
		return nil, err
	}
	page := &recordPage[Report]{Items: []Report{}, Counts: map[string]int{"all": 0, "pending": 0, "resolved": 0}}
	for _, group := range groups {
		page.Snapshot = max(page.Snapshot, group.LastID)
		page.Counts["all"] += group.Count
		if group.Resolved {
			page.Counts["resolved"] = group.Count
		} else {
			page.Counts["pending"] = group.Count
		}
	}
	offset := page.paginate(opts.pageOptions, opts.Status)
	if page.Pagination.TotalItems == 0 {
		return page, nil
	}
	status := opts.Status
	if status == "all" && opts.OrderBy == abusereport.FieldResolved && opts.Direction != "desc" {
		// With pending first and newest first within each group, only the
		// boundary page needs a mixed-direction sort. The others can read
		// a single range of the existing (resolved, id) index backwards.
		pending := page.Counts["pending"]
		switch {
		case offset >= pending:
			status = "resolved"
			offset -= pending
		case offset+opts.PageSize <= pending || page.Counts["resolved"] == 0:
			status = "pending"
		}
	}
	if status != "all" {
		q.Where(abusereport.Resolved(status == "resolved"))
	}
	order := ent.Asc
	if opts.Direction == "desc" {
		order = ent.Desc
	}
	if status == "all" || opts.OrderBy != abusereport.FieldResolved {
		q.Order(order(opts.OrderBy))
	}
	if opts.OrderBy != abusereport.FieldID {
		q.Order(ent.Desc(abusereport.FieldID))
	}
	rows, err := q.Where(abusereport.IDLTE(page.Snapshot)).Offset(offset).Limit(opts.PageSize).All(c)
	if err != nil {
		return nil, err
	}
	page.Items, err = enrichReports(c, d, rows)
	return page, err
}
