package pilot

import (
	"encoding/json"
	"net/http"
	"strings"
	"time"

	"github.com/jackc/pgx/v5/pgtype"

	"workbench.local/workbench/internal/admin/store"
	"workbench.local/workbench/internal/cases"
)

type logFilter struct {
	since   pgtype.Timestamptz
	until   pgtype.Timestamptz
	outcome string
	keyword string
	offset  int32
}

func adminAuditFilters(w http.ResponseWriter, req *http.Request) (logFilter, bool) {
	var filter logFilter
	if !accountAccess(req.Context()).AuditReader {
		failure(w, http.StatusForbidden, "查看日志需要单独的审计授权")
		return filter, false
	}
	offset, ok := assignmentPage(w, req, adminPageSize)
	if !ok {
		return filter, false
	}
	filter.offset = offset
	query := req.URL.Query()
	filter.keyword = strings.TrimSpace(query.Get("q"))
	filter.outcome = query.Get("result")
	if len(filter.keyword) > 160 || (filter.outcome != "" && filter.outcome != "success" && filter.outcome != "failure") {
		failure(w, http.StatusBadRequest, "请检查查询条件和操作结果")
		return filter, false
	}
	for _, bound := range []struct {
		key  string
		date *pgtype.Timestamptz
	}{
		{"from", &filter.since}, {"to", &filter.until},
	} {
		value := query.Get(bound.key)
		if value == "" {
			continue
		}
		date, err := time.ParseInLocation(time.DateOnly, value, ruleTimeZone)
		if err != nil || date.Year() < 1900 || date.Format(time.DateOnly) != value {
			failure(w, http.StatusBadRequest, "请输入有效的日志日期")
			return filter, false
		}
		if bound.key == "to" {
			date = date.AddDate(0, 0, 1)
		}
		*bound.date = pgtype.Timestamptz{Time: date, Valid: true}
	}
	if filter.since.Valid && filter.until.Valid && !filter.since.Time.Before(filter.until.Time) {
		failure(w, http.StatusBadRequest, "开始日期不得晚于结束日期")
		return filter, false
	}
	return filter, true
}

type auditEvent struct {
	ID        int64     `json:"id"`
	Actor     string    `json:"actor"`
	IP        string    `json:"ip"`
	Outcome   string    `json:"outcome"`
	CreatedAt time.Time `json:"createdAt"`
}

type operationEvent struct {
	auditEvent
	Action  string          `json:"action"`
	Target  string          `json:"target"`
	Details json.RawMessage `json:"details,omitempty"`
}

func (s service) operationAudit(w http.ResponseWriter, req *http.Request, user cases.Identity) {
	filter, ok := adminAuditFilters(w, req)
	if !ok {
		return
	}
	rows, err := store.New(s.db).ListOperationAudit(req.Context(), store.ListOperationAuditParams{
		Department: user.Department, Since: filter.since, Until: filter.until, Outcome: filter.outcome,
		Keyword: filter.keyword, StartAt: filter.offset,
	})
	if err != nil {
		unavailable(w, "list operation audit")
		return
	}
	items := make([]operationEvent, 0, min(adminPageSize, len(rows)))
	for _, row := range rows[:min(adminPageSize, len(rows))] {
		items = append(items, operationEvent{
			auditEvent: auditEvent{ID: row.ID, Actor: row.Actor, IP: row.Ip, Outcome: row.Result, CreatedAt: row.CreatedAt.Time},
			Action:     row.Action, Target: row.Target, Details: row.AccountChange,
		})
	}
	reply(w, http.StatusOK, map[string]any{"items": items, "hasNext": len(rows) > adminPageSize})
}

func (s service) loginAudit(w http.ResponseWriter, req *http.Request, user cases.Identity) {
	filter, ok := adminAuditFilters(w, req)
	if !ok {
		return
	}
	rows, err := store.New(s.db).ListLoginAudit(req.Context(), store.ListLoginAuditParams{
		Department: user.Department, Since: filter.since, Until: filter.until, ResultFilter: filter.outcome,
		Keyword: filter.keyword, StartAt: filter.offset,
	})
	if err != nil {
		unavailable(w, "list login audit")
		return
	}
	items := make([]auditEvent, 0, min(adminPageSize, len(rows)))
	for _, row := range rows[:min(adminPageSize, len(rows))] {
		items = append(items, auditEvent{ID: row.ID, Actor: row.Actor, IP: row.Ip, Outcome: row.Outcome, CreatedAt: row.CreatedAt.Time})
	}
	reply(w, http.StatusOK, map[string]any{"items": items, "hasNext": len(rows) > adminPageSize})
}
