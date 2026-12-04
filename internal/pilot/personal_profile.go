package pilot

import (
	"errors"
	"net/http"

	"github.com/jackc/pgx/v5"

	"workbench.local/workbench/internal/admin/store"
	"workbench.local/workbench/internal/cases"
)

type personalProfile struct {
	Code       string   `json:"code"`
	Name       string   `json:"name"`
	Login      string   `json:"login"`
	Department string   `json:"department"`
	Job        string   `json:"job"`
	Extension  string   `json:"extension"`
	Roles      []string `json:"roles"`
}

func (s service) personalProfile(w http.ResponseWriter, req *http.Request, _ cases.Identity) {
	w.Header().Set("Cache-Control", "no-store")
	ctx := req.Context()
	row, err := store.New(s.db).PersonalProfile(ctx, accountAccess(ctx).Code)
	if errors.Is(err, pgx.ErrNoRows) {
		s.rejectSession(w)
		return
	}
	if err != nil {
		unavailable(w, "read personal profile")
		return
	}

	assigned := map[string]bool{
		"communication": row.CommunicationAdmin, "performanceRules": row.PerformanceRuleAdmin,
		"settlement": row.PerformanceSettlementAdmin, "caseAssignee": row.CaseAssignee,
		"system": row.SystemAdmin, "audit": row.AuditReader,
	}
	for _, permission := range row.BusinessPermissions {
		assigned[permission] = true
	}
	roles := make([]string, 0, len(adminRoles))
	for _, role := range adminRoles {
		if assigned[role.ID] {
			roles = append(roles, role.Name)
		}
	}
	if len(roles) == 0 {
		roles = append(roles, "普通员工")
	}
	reply(w, http.StatusOK, personalProfile{
		Code: row.Code, Name: row.Name, Login: row.Login, Department: row.Department,
		Job: row.Job, Extension: row.Extension, Roles: roles,
	})
}
