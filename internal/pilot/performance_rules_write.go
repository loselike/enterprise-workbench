package pilot

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"strconv"

	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"

	"workbench.local/workbench/internal/cases"
	"workbench.local/workbench/internal/performance"
	"workbench.local/workbench/internal/performance/store"
)

type ruleCommandError struct {
	status  int
	message string
}

func (err ruleCommandError) Error() string { return err.message }

type ruleChange struct {
	ID      string `json:"id"`
	Version int32  `json:"version"`
}

func (s service) runRuleCommand(w http.ResponseWriter, req *http.Request, user cases.Identity, action string, status int,
	command func(context.Context, *store.Queries) (ruleChange, error)) {
	ctx := req.Context()
	var change ruleChange
	err := pgx.BeginFunc(ctx, s.db, func(tx pgx.Tx) error {
		q := store.New(tx)
		manage, err := rulePermission(ctx, q, user, true)
		if err != nil {
			return err
		}
		if !manage {
			return ruleCommandError{http.StatusForbidden, "当前账号无权保存或发布该部门的业绩规则"}
		}
		change, err = command(ctx, q)
		if err != nil {
			return err
		}
		target := change.ID + "/v" + strconv.Itoa(int(change.Version))
		return audit(ctx, tx, user, action, target)
	})
	var rejected ruleCommandError
	switch {
	case errors.As(err, &rejected):
		failure(w, rejected.status, rejected.message)
	case errors.Is(err, pgx.ErrNoRows):
		failure(w, http.StatusNotFound, "未找到规则")
	case err != nil:
		unavailable(w, action)
	default:
		reply(w, status, change)
	}
}

func validateRuleDraft(ctx context.Context, q *store.Queries, department, kind string, draft performance.DraftInput) (pgtype.Date, error) {
	date, err := draft.Validate(kind)
	if err != nil {
		return pgtype.Date{}, ruleCommandError{http.StatusBadRequest, err.Error()}
	}
	if config := draft.Settings.Commission; config != nil && len(config.Shares) > 0 {
		people, err := q.RuleSharePeople(ctx, department)
		if err != nil {
			return pgtype.Date{}, err
		}
		allowed := make(map[string]bool, len(people))
		for _, person := range people {
			allowed[person.Code] = true
		}
		for _, share := range config.Shares {
			if !allowed[share.Employee] {
				return pgtype.Date{}, ruleCommandError{http.StatusBadRequest, "分成人员必须属于本部门"}
			}
		}
	}
	return pgtype.Date{Time: date, Valid: true}, nil
}

func insertRuleDraft(ctx context.Context, q *store.Queries, user cases.Identity, change ruleChange,
	date pgtype.Date, draft performance.DraftInput) error {
	data, err := json.Marshal(draft.Settings)
	if err != nil {
		return err
	}
	return q.CreateRuleDraft(ctx, store.CreateRuleDraftParams{
		RuleID: change.ID, Version: change.Version, EffectiveOn: date, Enabled: *draft.Enabled, Settings: data, SavedBy: user.Name,
	})
}

func (s service) createPerformanceRule(w http.ResponseWriter, req *http.Request, user cases.Identity) {
	var body struct {
		performance.RuleScope
		Draft performance.DraftInput `json:"draft"`
	}
	if !readJSON(w, req, &body) {
		return
	}
	s.runRuleCommand(w, req, user, "performance_rule_created", http.StatusCreated, func(ctx context.Context, q *store.Queries) (ruleChange, error) {
		if err := body.Normalize(); err != nil {
			return ruleChange{}, ruleCommandError{http.StatusBadRequest, err.Error()}
		}
		date, err := validateRuleDraft(ctx, q, user.Department, body.Kind, body.Draft)
		if err != nil {
			return ruleChange{}, err
		}
		change := ruleChange{ID: newUUID().String(), Version: 1}
		inserted, err := q.CreateRuleSet(ctx, store.CreateRuleSetParams{ID: change.ID,
			Department: user.Department, Kind: body.Kind, Name: body.Name, Principal: body.Principal,
			CaseType: body.CaseType, Placement: body.Placement, PlacementSub: body.PlacementSub})
		if err != nil {
			return ruleChange{}, err
		}
		if inserted == 0 {
			return ruleChange{}, ruleCommandError{http.StatusConflict, "同一规则类型与适用范围已存在，请从原规则新增版本"}
		}
		return change, insertRuleDraft(ctx, q, user, change, date, body.Draft)
	})
}

func (s service) savePerformanceRuleDraft(w http.ResponseWriter, req *http.Request, user cases.Identity) {
	var body struct {
		Version  int32 `json:"version"`
		Revision int32 `json:"revision"`
		performance.DraftInput
	}
	if !readJSON(w, req, &body) {
		return
	}
	id := chi.URLParam(req, "ruleID")
	s.runRuleCommand(w, req, user, "performance_rule_saved", http.StatusOK, func(ctx context.Context, q *store.Queries) (ruleChange, error) {
		rule, err := q.LockRuleSet(ctx, store.LockRuleSetParams{ID: id, Department: user.Department})
		if err != nil {
			return ruleChange{}, err
		}
		latest, err := q.LatestRuleVersion(ctx, id)
		if err != nil {
			return ruleChange{}, err
		}
		expected := latest.Revision
		if latest.PublishedAt.Valid {
			expected = 0
		}
		if latest.Version != body.Version || expected != body.Revision {
			return ruleChange{}, ruleCommandError{http.StatusConflict, "规则版本已更新，请重新打开后修改"}
		}
		date, err := validateRuleDraft(ctx, q, user.Department, rule.Kind, body.DraftInput)
		if err != nil {
			return ruleChange{}, err
		}
		change := ruleChange{ID: id, Version: latest.Version}
		if latest.PublishedAt.Valid {
			change.Version++
			return change, insertRuleDraft(ctx, q, user, change, date, body.DraftInput)
		}
		data, err := json.Marshal(body.Settings)
		if err != nil {
			return ruleChange{}, err
		}
		return change, q.UpdateRuleDraft(ctx, store.UpdateRuleDraftParams{
			RuleID: id, Version: latest.Version, EffectiveOn: date, Enabled: *body.Enabled, Settings: data, SavedBy: user.Name,
		})
	})
}

func (s service) publishPerformanceRule(w http.ResponseWriter, req *http.Request, user cases.Identity) {
	var body struct {
		Version  int32 `json:"version"`
		Revision int32 `json:"revision"`
	}
	if !readJSON(w, req, &body) {
		return
	}
	id := chi.URLParam(req, "ruleID")
	s.runRuleCommand(w, req, user, "performance_rule_published", http.StatusOK, func(ctx context.Context, q *store.Queries) (ruleChange, error) {
		rule, err := q.LockRuleSet(ctx, store.LockRuleSetParams{ID: id, Department: user.Department})
		if err != nil {
			return ruleChange{}, err
		}
		latest, err := q.LatestRuleVersion(ctx, id)
		if err != nil {
			return ruleChange{}, err
		}
		if latest.PublishedAt.Valid || latest.Version != body.Version || latest.Revision != body.Revision {
			return ruleChange{}, ruleCommandError{http.StatusConflict, "草稿已变更或发布，请刷新后查看"}
		}
		if latest.EffectiveOn.Time.Before(ruleToday()) {
			return ruleChange{}, ruleCommandError{http.StatusBadRequest, "生效日期不得早于发布日期"}
		}
		last, err := q.LatestPublishedRule(ctx, id)
		if err != nil && !errors.Is(err, pgx.ErrNoRows) {
			return ruleChange{}, err
		}
		if last.Valid && !latest.EffectiveOn.Time.After(last.Time) {
			return ruleChange{}, ruleCommandError{http.StatusConflict, "生效日期须晚于上一已发布版本"}
		}
		var settings performance.RuleSettings
		if err := json.Unmarshal(latest.Settings, &settings); err != nil {
			return ruleChange{}, err
		}
		if _, err := validateRuleDraft(ctx, q, user.Department, rule.Kind, performance.DraftInput{
			EffectiveOn: ruleDateString(latest.EffectiveOn), Enabled: &latest.Enabled, Settings: settings,
		}); err != nil {
			return ruleChange{}, err
		}
		return ruleChange{ID: id, Version: latest.Version}, q.PublishRuleDraft(ctx, store.PublishRuleDraftParams{
			Actor: user.Name, RuleID: id, Version: latest.Version,
		})
	})
}
