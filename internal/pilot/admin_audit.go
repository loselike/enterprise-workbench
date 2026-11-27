package pilot

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"net/http"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5/pgtype"

	"workbench.local/workbench/internal/admin/store"
	"workbench.local/workbench/internal/authorization"
	"workbench.local/workbench/internal/cases"
)

type auditMode string

const (
	operationLog auditMode = "operations"
	loginLog     auditMode = "logins"
)

type logFilter struct {
	since, until, beforeTime                   pgtype.Timestamptz
	beforeID, eventID                          int64
	keyword, outcome, operator, action, target string
	accountType                                string
	patterns                                   []string
	excludePatterns                            bool
	offset                                     int32
	pageSize                                   int32
}

func requireAuditReader(w http.ResponseWriter, req *http.Request) bool {
	if accountPolicy(accountAccess(req.Context())).Allows(authorization.ReadAudit) {
		return true
	}
	failure(w, http.StatusForbidden, "查看日志需要单独的审计授权")
	return false
}

func adminAuditFilters(w http.ResponseWriter, req *http.Request, mode auditMode) (logFilter, bool) {
	var filter logFilter
	query := req.URL.Query()
	filter.keyword = strings.TrimSpace(query.Get("q"))
	filter.outcome = query.Get("result")
	filter.operator = strings.TrimSpace(query.Get("actor"))
	filter.target = query.Get("target")
	filter.action = strings.TrimSpace(query.Get("action"))
	filter.accountType = query.Get("accountType")

	patterns, validModule := modulePatterns(query.Get("module"))
	validResult := filter.outcome == "" || filter.outcome == "success" || filter.outcome == "failure"
	if mode == loginLog {
		validResult = validResult || filter.outcome == "disabled" || filter.outcome == "unknown"
		validModule = query.Get("module") == "" && filter.target == "" && filter.action == ""
	} else {
		validResult = validResult || filter.outcome == "denied" || filter.outcome == "failed"
	}
	validAccountType := filter.accountType == "" || (mode == loginLog && (filter.accountType == "known" || filter.accountType == "unknown"))
	if !validModule || !validResult || !validAccountType {
		failure(w, http.StatusBadRequest, "请检查日志模块、结果和账号类型")
		return filter, false
	}
	criteria := filter.keyword + filter.operator + filter.action + filter.target
	if !utf8.ValidString(criteria) || len(filter.keyword) > 160 || len(filter.operator) > 160 || len(filter.action) > 80 || len(filter.target) > 4096 ||
		strings.ContainsRune(criteria, 0) {
		failure(w, http.StatusBadRequest, "请检查日志查询条件")
		return filter, false
	}
	filter.patterns, filter.excludePatterns = patterns, query.Get("module") == "other"
	for _, bound := range []struct {
		key  string
		date *pgtype.Timestamptz
	}{{"from", &filter.since}, {"to", &filter.until}} {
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
	size, ok := readAdminPageSize(w, req)
	if !ok {
		return filter, false
	}
	filter.pageSize = size
	if cursor := query.Get("cursor"); cursor != "" {
		id, timestamp, ok := parseAuditCursor(cursor)
		if !ok || query.Get("page") != "" {
			failure(w, http.StatusBadRequest, "日志翻页位置无效")
			return filter, false
		}
		filter.beforeID, filter.beforeTime = id, pgtype.Timestamptz{Time: timestamp, Valid: true}
	} else {
		offset, ok := assignmentPage(w, req, size)
		if !ok {
			return filter, false
		}
		filter.offset = offset
	}
	return filter, true
}

type auditEvent struct {
	ID          int64           `json:"id"`
	Actor       string          `json:"actor"`
	IP          string          `json:"ip"`
	Outcome     string          `json:"outcome"`
	CreatedAt   time.Time       `json:"createdAt"`
	Action      string          `json:"action,omitempty"`
	ActionLabel string          `json:"actionLabel"`
	Module      *auditModule    `json:"module,omitempty"`
	Target      string          `json:"target,omitempty"`
	Details     json.RawMessage `json:"details,omitempty"`
}

func readAuditEvents(ctx context.Context, q *store.Queries, department string, mode auditMode, filter logFilter, limit int32) ([]auditEvent, error) {
	items := []auditEvent{}
	if mode == loginLog {
		rows, err := q.ListLoginAudit(ctx, store.ListLoginAuditParams{
			Department: department, EventID: filter.eventID, Since: filter.since, Until: filter.until,
			BeforeTime: filter.beforeTime, BeforeID: filter.beforeID, ResultFilter: filter.outcome,
			AccountType: filter.accountType, Operator: filter.operator, Keyword: filter.keyword, StartAt: filter.offset, MaxRows: limit,
		})
		if err != nil {
			return nil, err
		}
		for _, row := range rows {
			label := "试运行访问码登录"
			switch row.Outcome {
			case "unknown":
				label = "访问码校验失败"
			case "disabled":
				label = "账号已停用"
			}
			items = append(items, auditEvent{ID: row.ID, Actor: row.Actor, IP: row.Ip, Outcome: row.Outcome,
				CreatedAt: row.CreatedAt.Time, ActionLabel: label})
		}
		return items, nil
	}
	patterns := filter.patterns
	if patterns == nil {
		patterns = []string{}
	}
	rows, err := q.ListOperationAudit(ctx, store.ListOperationAuditParams{
		Department: department, EventID: filter.eventID, Since: filter.since, Until: filter.until,
		BeforeID: filter.beforeID, Outcome: filter.outcome, Keyword: filter.keyword, EventAction: filter.action,
		Operator: filter.operator, TargetFilter: filter.target, Patterns: patterns, ExcludePatterns: filter.excludePatterns,
		StartAt: filter.offset, MaxRows: limit,
	})
	if err != nil {
		return nil, err
	}
	for _, row := range rows {
		module := moduleForAction(row.Action)
		label := auditActionLabels[row.Action]
		if label == "" {
			label = row.Action
		}
		items = append(items, auditEvent{ID: row.ID, Actor: row.Actor, IP: row.Ip, Outcome: row.Result,
			CreatedAt: row.CreatedAt.Time, Action: row.Action, ActionLabel: label, Module: &module,
			Target: row.Target, Details: row.AccountChange})
	}
	return items, nil
}

func auditCursor(event auditEvent) string {
	value := strconv.FormatInt(event.ID, 10) + "/" + event.CreatedAt.UTC().Format(time.RFC3339Nano)
	return base64.RawURLEncoding.EncodeToString([]byte(value))
}

func parseAuditCursor(raw string) (int64, time.Time, bool) {
	if len(raw) > 80 {
		return 0, time.Time{}, false
	}
	decoded, err := base64.RawURLEncoding.DecodeString(raw)
	idText, timestamp, found := strings.Cut(string(decoded), "/")
	id, idErr := strconv.ParseInt(idText, 10, 64)
	at, timeErr := time.Parse(time.RFC3339Nano, timestamp)
	return id, at, err == nil && found && idErr == nil && timeErr == nil && id > 0 && at.Year() >= 1900
}

func (s service) listAudit(mode auditMode) action {
	return func(w http.ResponseWriter, req *http.Request, user cases.Identity) {
		if !requireAuditReader(w, req) {
			return
		}
		filter, ok := adminAuditFilters(w, req, mode)
		if !ok {
			return
		}
		items, err := readAuditEvents(req.Context(), store.New(s.db), user.Department, mode, filter, filter.pageSize+1)
		if err != nil {
			unavailable(w, "list audit events")
			return
		}
		var next string
		if len(items) > int(filter.pageSize) {
			items = items[:filter.pageSize]
			next = auditCursor(items[len(items)-1])
		}
		modules := auditModules
		if mode == loginLog {
			modules = nil
		}
		reply(w, http.StatusOK, map[string]any{"items": items, "hasNext": next != "", "nextCursor": next, "modules": modules})
	}
}

func (s service) auditDetail(mode auditMode) action {
	return func(w http.ResponseWriter, req *http.Request, user cases.Identity) {
		if !requireAuditReader(w, req) {
			return
		}
		id, err := strconv.ParseInt(chi.URLParam(req, "id"), 10, 64)
		if err != nil || id < 1 {
			failure(w, http.StatusBadRequest, "请选择有效的日志编号")
			return
		}
		rows, err := readAuditEvents(req.Context(), store.New(s.db), user.Department, mode, logFilter{eventID: id}, 1)
		if err != nil {
			unavailable(w, "find audit event")
			return
		}
		if len(rows) == 0 {
			failure(w, http.StatusNotFound, "未找到日志记录")
			return
		}
		reply(w, http.StatusOK, rows[0])
	}
}
