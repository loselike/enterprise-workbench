package pilot

import (
	"context"
	"errors"
	"net/http"
	"slices"

	"github.com/jackc/pgx/v5"

	"workbench.local/workbench/internal/admin/store"
	"workbench.local/workbench/internal/authorization"
	"workbench.local/workbench/internal/cases"
	"workbench.local/workbench/internal/identity"
	performance "workbench.local/workbench/internal/performance/store"
)

type performanceAdminKey struct{}

func (s service) performanceAdministrator(account store.AccountAccessRow) bool {
	facts := accountPolicy(account)
	facts.Formal = s.formal != nil
	facts.SuperAdmin = s.superAdminCode != "" && account.Code == s.superAdminCode
	return facts.Allows(authorization.SelectPerformanceDepartment)
}

func (s service) performanceScope(handler action) action {
	return func(w http.ResponseWriter, req *http.Request, user cases.Identity) {
		admin := s.performanceAdministrator(accountAccess(req.Context()))
		values := req.URL.Query()["department"]
		if len(values) > 1 || (len(values) == 1 && !validActivationField(values[0], 100)) {
			failure(w, http.StatusBadRequest, "请选择有效的业绩部门")
			return
		}
		if len(values) == 1 && values[0] != user.Department {
			if !admin {
				failure(w, http.StatusForbidden, "当前账号只能访问本部门业绩")
				return
			}
			var valid bool
			err := s.db.QueryRow(req.Context(), `
				SELECT EXISTS(SELECT 1 FROM workbench_department WHERE id=$1 AND id<>$2)`,
				values[0], identity.UnassignedDepartment).Scan(&valid)
			if err != nil {
				unavailable(w, "verify performance department")
				return
			}
			if !valid {
				failure(w, http.StatusNotFound, "业绩部门不存在")
				return
			}
			user.Department = values[0]
		}
		ctx := context.WithValue(req.Context(), performanceAdminKey{}, admin)
		handler(w, req.WithContext(ctx), user)
	}
}

func (s service) listPerformanceDepartments(w http.ResponseWriter, req *http.Request, user cases.Identity) {
	if !s.performanceAdministrator(accountAccess(req.Context())) {
		failure(w, http.StatusForbidden, "此入口仅向指定系统管理员开放")
		return
	}
	type department struct {
		ID   string `json:"id"`
		Name string `json:"name"`
	}
	rows, err := s.db.Query(req.Context(), `SELECT id,name FROM workbench_department WHERE id<>$1 ORDER BY name,id`, identity.UnassignedDepartment)
	if err != nil {
		unavailable(w, "list performance departments")
		return
	}
	items, err := pgx.CollectRows(rows, pgx.RowToStructByPos[department])
	if err != nil {
		unavailable(w, "read performance departments")
		return
	}
	reply(w, http.StatusOK, map[string]any{"items": items, "current": user.Department})
}

func performancePermission(ctx context.Context, q *performance.Queries, user cases.Identity, action authorization.AccountAction, lock bool) (bool, error) {
	code := accountAccess(ctx).Code
	var row performance.PerformanceActorRow
	var err error
	if lock {
		var locked performance.LockPerformanceActorRow
		locked, err = q.LockPerformanceActor(ctx, code)
		row = performance.PerformanceActorRow(locked)
	} else {
		row, err = q.PerformanceActor(ctx, code)
	}
	if errors.Is(err, pgx.ErrNoRows) {
		return false, nil
	}
	if err != nil {
		return false, err
	}
	admin, _ := ctx.Value(performanceAdminKey{}).(bool)
	facts := authorization.Account{
		Enabled: row.AccountEnabled, SystemAdmin: row.SystemAdmin, SuperAdmin: admin, Formal: formalIdentity(ctx),
		Department: row.Department, TargetDepartment: user.Department,
		RuleAdmin: row.PerformanceRuleAdmin, SettlementAdmin: row.PerformanceSettlementAdmin,
	}
	return facts.Allows(action), nil
}

func performanceBusinessAccess(ctx context.Context, db policyReader, user cases.Identity, lock bool, permissions ...string) (bool, error) {
	access, err := loadBusinessAccess(ctx, db, lock)
	if errors.Is(err, pgx.ErrNoRows) {
		return false, nil
	}
	if err != nil || !access.enabled {
		return false, err
	}
	superAdmin, _ := ctx.Value(performanceAdminKey{}).(bool)
	return access.allowsPerformance(user.Department, superAdmin, permissions...), nil
}

func (access businessAccess) allowsPerformance(department string, superAdmin bool, permissions ...string) bool {
	return access.enabled && ((superAdmin && access.systemAdmin) || (access.department == department && slices.ContainsFunc(
		permissions, func(permission string) bool { return slices.Contains(access.grants, permission) })))
}

func reportEmployee(ctx context.Context, db policyReader, user cases.Identity, requested string) (string, bool, error) {
	allowed, err := performanceBusinessAccess(ctx, db, user, false, performanceDetailPermission)
	if err != nil || allowed {
		return requested, allowed, err
	}
	code := accountAccess(ctx).Code
	if requested != "" && requested != code {
		return "", false, settlementError{http.StatusForbidden, "当前账号仅可查看本人的业绩明细"}
	}
	return code, false, nil
}
