package pilot

import (
	"net/http"
	"strconv"
	"time"

	"workbench.local/workbench/internal/admin/store"
	"workbench.local/workbench/internal/cases"
)

type ruleAuditEvent struct {
	ID        int64     `json:"id"`
	Kind      string    `json:"kind"`
	Action    string    `json:"action"`
	Actor     string    `json:"actor"`
	CreatedAt time.Time `json:"createdAt"`
}

func (s service) communicationRuleAudit(w http.ResponseWriter, req *http.Request, user cases.Identity) {
	if !requireAuditReader(w, req) {
		return
	}
	query := req.URL.Query()
	view, kind := query.Get("view"), query.Get("kind")
	if (view != "" && view != "latest") || (view == "latest" && kind != "") || (kind != "" && kind != "specified" && kind != "lead" && kind != "same") {
		failure(w, http.StatusBadRequest, "请选择有效的规则记录范围")
		return
	}
	var before int64
	if raw := query.Get("before"); raw != "" {
		var err error
		before, err = strconv.ParseInt(raw, 10, 64)
		if err != nil || before < 1 || view == "latest" {
			failure(w, http.StatusBadRequest, "规则记录翻页位置无效")
			return
		}
	}

	ctx := req.Context()
	q := store.New(s.db)
	items := []ruleAuditEvent{}
	if view == "latest" {
		rows, err := q.LatestCommunicationRuleAudit(ctx, user.Department)
		if err != nil {
			unavailable(w, "read latest communication rule audit")
			return
		}
		for _, row := range rows {
			items = append(items, ruleAuditEvent{row.ID, row.Target, row.Action, row.Actor, row.CreatedAt.Time})
		}
		reply(w, http.StatusOK, map[string]any{"items": items, "nextBefore": 0})
		return
	}

	rows, err := q.CommunicationRuleAuditHistory(ctx, store.CommunicationRuleAuditHistoryParams{
		Department: user.Department, RuleKind: kind, BeforeID: before,
	})
	if err != nil {
		unavailable(w, "read communication rule audit history")
		return
	}
	var next int64
	if len(rows) > 20 {
		rows = rows[:20]
		next = rows[len(rows)-1].ID
	}
	for _, row := range rows {
		items = append(items, ruleAuditEvent{row.ID, row.Target, row.Action, row.Actor, row.CreatedAt.Time})
	}
	reply(w, http.StatusOK, map[string]any{"items": items, "nextBefore": next})
}
