package pilot

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"strings"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"

	"workbench.local/workbench/internal/authorization"
	"workbench.local/workbench/internal/cases"
	"workbench.local/workbench/internal/performance"
	"workbench.local/workbench/internal/performance/store"
)

const rulePageSize = 12

var ruleTimeZone = time.FixedZone("Asia/Shanghai", 8*60*60)

type ruleView struct {
	performance.RuleScope
	ID string `json:"id"`
}

type ruleListView struct {
	ruleView
	ActiveVersion int32  `json:"activeVersion"`
	ActiveEnabled bool   `json:"activeEnabled"`
	ActiveOn      string `json:"activeOn,omitempty"`
	DraftVersion  int32  `json:"draftVersion"`
	NextOn        string `json:"nextOn,omitempty"`
}

type rulePerson struct {
	Code string `json:"code"`
	Name string `json:"name"`
}

type ruleVersionView struct {
	Version     int32           `json:"version"`
	Revision    int32           `json:"revision"`
	EffectiveOn string          `json:"effectiveOn"`
	Enabled     bool            `json:"enabled"`
	Settings    json.RawMessage `json:"settings"`
	SavedBy     string          `json:"savedBy"`
	SavedAt     time.Time       `json:"savedAt"`
	PublishedAt *time.Time      `json:"publishedAt,omitempty"`
	PublishedBy string          `json:"publishedBy,omitempty"`
}

func ruleToday() time.Time {
	year, month, day := time.Now().In(ruleTimeZone).Date()
	return time.Date(year, month, day, 0, 0, 0, 0, time.UTC)
}

func ruleDateString(date pgtype.Date) string {
	if !date.Valid {
		return ""
	}
	return date.Time.Format(time.DateOnly)
}

func ruleQueryDate(w http.ResponseWriter, req *http.Request, today time.Time) (pgtype.Date, bool) {
	date := today
	if raw := req.URL.Query().Get("asOf"); raw != "" {
		var err error
		date, err = performance.ParseRuleDate(raw)
		if err != nil {
			failure(w, http.StatusBadRequest, "请选择有效的查询日期")
			return pgtype.Date{}, false
		}
	}
	return pgtype.Date{Time: date, Valid: true}, true
}

func rulePermission(ctx context.Context, q *store.Queries, user cases.Identity) (bool, error) {
	role, err := q.CanManagePerformanceRules(ctx, store.CanManagePerformanceRulesParams{Department: user.Department, Actor: user.Name})
	if err != nil {
		return false, err
	}
	facts := accountPolicy(accountAccess(ctx))
	facts.RuleAdmin = role
	return facts.Allows(authorization.ManagePerformanceRules), nil
}

func (s service) listPerformanceRules(w http.ResponseWriter, req *http.Request, user cases.Identity) {
	offset, ok := assignmentPage(w, req, rulePageSize)
	if !ok {
		return
	}
	kind := req.URL.Query().Get("kind")
	keyword := strings.TrimSpace(req.URL.Query().Get("q"))
	if !performance.RuleKind(kind) || len(keyword) > 240 {
		failure(w, http.StatusBadRequest, "请选择规则类型或缩短查询条件")
		return
	}
	today := ruleToday()
	asOf, ok := ruleQueryDate(w, req, today)
	if !ok {
		return
	}
	ctx := req.Context()
	q := store.New(s.db)
	manage, err := rulePermission(ctx, q, user)
	if err != nil {
		unavailable(w, "read performance rule access")
		return
	}
	rows, err := q.ListRuleSets(ctx, store.ListRuleSetsParams{
		Department: user.Department, Kind: kind, Keyword: keyword, CanManage: manage, AsOf: asOf, StartAt: offset,
	})
	if err != nil {
		unavailable(w, "list performance rules")
		return
	}
	items := make([]ruleListView, 0, min(len(rows), rulePageSize))
	for _, row := range rows[:min(len(rows), rulePageSize)] {
		items = append(items, ruleListView{ruleView: ruleView{ID: row.ID, RuleScope: performance.RuleScope{
			Kind: row.Kind, Name: row.Name, Principal: row.Principal, CaseType: row.CaseType,
			Placement: row.Placement, PlacementSub: row.PlacementSub,
		}}, ActiveVersion: row.ActiveVersion, ActiveEnabled: row.ActiveEnabled, ActiveOn: ruleDateString(row.ActiveOn),
			DraftVersion: row.DraftVersion, NextOn: ruleDateString(row.NextOn)})
	}
	people := []rulePerson{}
	if manage && kind == performance.Commission {
		members, err := q.RuleSharePeople(ctx, user.Department)
		if err != nil {
			unavailable(w, "list performance rule staff")
			return
		}
		for _, member := range members {
			people = append(people, rulePerson(member))
		}
	}
	reply(w, http.StatusOK, map[string]any{"items": items, "people": people, "canManage": manage,
		"today": today.Format(time.DateOnly), "hasNext": len(rows) > rulePageSize})
}

func (s service) performanceRuleDetail(w http.ResponseWriter, req *http.Request, user cases.Identity) {
	offset, ok := assignmentPage(w, req, rulePageSize)
	if !ok {
		return
	}
	asOf, ok := ruleQueryDate(w, req, ruleToday())
	if !ok {
		return
	}
	ctx, id := req.Context(), chi.URLParam(req, "ruleID")
	var meta store.PerformanceRuleSet
	var versions []store.PerformanceRuleVersion
	var active int32
	err := pgx.BeginTxFunc(ctx, s.db, pgx.TxOptions{IsoLevel: pgx.RepeatableRead, AccessMode: pgx.ReadOnly}, func(tx pgx.Tx) error {
		q := store.New(tx)
		manage, err := rulePermission(ctx, q, user)
		if err != nil {
			return err
		}
		meta, err = q.ReadRuleSet(ctx, store.ReadRuleSetParams{ID: id, Department: user.Department, CanManage: manage})
		if err != nil {
			return err
		}
		versions, err = q.ListRuleVersions(ctx, store.ListRuleVersionsParams{RuleID: id, CanManage: manage, StartAt: offset})
		if err != nil {
			return err
		}
		active, err = q.RuleAtDate(ctx, store.RuleAtDateParams{RuleID: id, AsOf: asOf})
		if errors.Is(err, pgx.ErrNoRows) {
			return nil
		}
		return err
	})
	switch {
	case errors.Is(err, pgx.ErrNoRows):
		failure(w, http.StatusNotFound, "未找到规则")
		return
	case err != nil:
		unavailable(w, "read performance rule history")
		return
	}
	items := make([]ruleVersionView, 0, min(len(versions), rulePageSize))
	for _, row := range versions[:min(len(versions), rulePageSize)] {
		item := ruleVersionView{Version: row.Version, Revision: row.Revision, EffectiveOn: ruleDateString(row.EffectiveOn),
			Enabled: row.Enabled, Settings: row.Settings, SavedBy: row.SavedBy, SavedAt: row.SavedAt.Time}
		if row.PublishedAt.Valid {
			item.PublishedAt = &row.PublishedAt.Time
			item.PublishedBy = row.PublishedBy.String
		}
		items = append(items, item)
	}
	reply(w, http.StatusOK, map[string]any{"rule": ruleView{ID: meta.ID, RuleScope: performance.RuleScope{
		Kind: meta.Kind, Name: meta.Name, Principal: meta.Principal, CaseType: meta.CaseType,
		Placement: meta.Placement, PlacementSub: meta.PlacementSub,
	}}, "activeVersion": active, "versions": items, "hasNext": len(versions) > rulePageSize})
}
