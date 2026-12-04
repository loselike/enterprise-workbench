package pilot

import (
	"context"
	"errors"
	"net/http"
	"slices"

	"github.com/jackc/pgx/v5"

	"workbench.local/workbench/internal/cases"
)

const (
	caseImportPermission        = "caseImport"
	caseAssignPermission        = "caseAssign"
	caseReassignPermission      = "caseReassign"
	cpmsImportPermission        = "cpmsImport"
	cpmsWithdrawPermission      = "cpmsWithdraw"
	performanceDetailPermission = "performanceDetail"
	performanceExportPermission = "performanceExport"
)

type businessAccess struct {
	enabled, systemAdmin bool
	department           string
	grants               []string
}

func loadBusinessAccess(ctx context.Context, db policyReader, lock bool) (businessAccess, error) {
	var access businessAccess
	query := "SELECT department, account_enabled, system_admin, business_permissions FROM pilot_directory_person WHERE code=$1"
	if lock {
		query += " FOR SHARE"
	}
	rows, err := db.Query(ctx, query, accountAccess(ctx).Code)
	if err != nil {
		return access, err
	}
	return pgx.CollectExactlyOneRow(rows, func(row pgx.CollectableRow) (businessAccess, error) {
		err := row.Scan(&access.department, &access.enabled, &access.systemAdmin, &access.grants)
		return access, err
	})
}

func (a businessAccess) canCase(department, permission string) bool {
	return a.enabled && a.department == department && (a.systemAdmin || slices.Contains(a.grants, permission))
}

func (s service) caseCapabilities(w http.ResponseWriter, req *http.Request, user cases.Identity) {
	access, err := loadBusinessAccess(req.Context(), s.db, false)
	if err != nil {
		unavailable(w, "read case capabilities")
		return
	}
	reply(w, http.StatusOK, map[string]bool{
		"canImport":   access.canCase(user.Department, caseImportPermission),
		"canAssign":   access.canCase(user.Department, caseAssignPermission),
		"canReassign": access.canCase(user.Department, caseAssignPermission) && access.canCase(user.Department, caseReassignPermission),
	})
}

var errCasePermission = errors.New("case operation not granted")

func requireCasePermission(ctx context.Context, db policyReader, department, permission string, lock bool) error {
	access, err := loadBusinessAccess(ctx, db, lock)
	if errors.Is(err, pgx.ErrNoRows) || (err == nil && !access.canCase(department, permission)) {
		return errCasePermission
	}
	return err
}

func (s service) caseAction(permission string, handler action) action {
	return func(w http.ResponseWriter, req *http.Request, user cases.Identity) {
		err := requireCasePermission(req.Context(), s.db, user.Department, permission, false)
		switch {
		case errors.Is(err, errCasePermission):
			failure(w, http.StatusForbidden, "当前账号没有本部门的案件操作权限")
		case err != nil:
			unavailable(w, "read case permissions")
		default:
			handler(w, req, user)
		}
	}
}
