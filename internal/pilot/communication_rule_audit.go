package pilot

import (
	"encoding/json"
	"net/http"
	"strconv"
	"time"

	"github.com/jackc/pgx/v5"
	"workbench.local/workbench/internal/cases"
)

type ruleAuditEvent struct {
	ID         int64           `json:"id"`
	Kind       string          `json:"kind"`
	Action     string          `json:"action"`
	Actor      string          `json:"actor"`
	CreatedAt  time.Time       `json:"createdAt"`
	Department string          `json:"department"`
	Scope      string          `json:"scope"`
	From       string          `json:"from"`
	To         string          `json:"to"`
	Before     json.RawMessage `json:"before,omitempty"`
	After      json.RawMessage `json:"after,omitempty"`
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

	scope, from, to := query.Get("scope"), query.Get("from"), query.Get("to")
	key := canonicalRule(communicationRule{Kind: kind, Scope: scope, From: from, To: to})
	exact := query.Has("scope") || query.Has("from") || query.Has("to")
	if (exact && (kind == "" || !validRule(key))) || (view == "latest" && exact) {
		failure(w, http.StatusBadRequest, "请选择有效的规则范围")
		return
	}
	ctx := req.Context()
	rows, err := s.db.Query(ctx, `WITH events AS (
	    SELECT id,target AS kind,action,actor,created_at,department,
	        COALESCE(communication_rule_change->>'scope','') AS scope,
	        COALESCE(communication_rule_change->>'from','') AS source,
	        COALESCE(communication_rule_change->>'to','') AS destination,
	        communication_rule_change->'before' AS before_state,communication_rule_change->'after' AS after_state
	    FROM pilot_audit WHERE action IN ('communication_rule_save','communication_rule_delete')
	      AND ($2 OR CASE
	          WHEN communication_rule_change IS NULL THEN department=$1
	          WHEN target='specified' THEN $1 IN (communication_rule_change->>'from',communication_rule_change->>'to')
	          ELSE communication_rule_change->>'scope' IN ('',$1) END)
	      AND ($3='' OR target=$3) AND ($4::bigint=0 OR id<$4)
	), ranked AS (
	    SELECT *,row_number() OVER(PARTITION BY kind,scope,source,destination ORDER BY id DESC) AS revision
	    FROM events
	    WHERE NOT $6 OR (scope=$7 AND source=$8 AND destination=$9)
	)
	SELECT id,kind,action,actor,created_at,department,scope,source,destination,before_state,after_state
	FROM ranked WHERE NOT $5 OR revision=1 ORDER BY id DESC LIMIT CASE WHEN $5 THEN NULL ELSE 21 END`,
		user.Department, accountAccess(ctx).SystemAdmin, kind, before, view == "latest", exact, key.Scope, key.From, key.To)
	if err != nil {
		unavailable(w, "read communication rule audit")
		return
	}
	items, err := pgx.CollectRows(rows, pgx.RowToStructByPos[ruleAuditEvent])
	if err != nil {
		unavailable(w, "read communication rule audit")
		return
	}
	var next int64
	if view != "latest" && len(items) > 20 {
		items = items[:20]
		next = items[len(items)-1].ID
	}
	reply(w, http.StatusOK, map[string]any{"items": items, "nextBefore": next})
}
