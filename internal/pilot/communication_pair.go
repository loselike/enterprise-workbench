package pilot

import (
	"context"
	"fmt"
	"net/http"

	"github.com/jackc/pgx/v5"

	"workbench.local/workbench/internal/authorization"
	"workbench.local/workbench/internal/cases"
)

func validPairSetting(mask *int, inherit bool) bool {
	return (mask == nil) == inherit && (mask == nil || (*mask >= 0 && *mask <= directBoth))
}

func (s service) getCommunicationPair(w http.ResponseWriter, req *http.Request, _ cases.Identity) {
	ctx := req.Context()
	if !accountPolicy(accountAccess(ctx)).Allows(authorization.ManageCommunicationPairs) {
		failure(w, http.StatusForbidden, "需要系统管理员权限")
		return
	}
	policies, err := loadPolicies(ctx, s.db)
	if err != nil {
		unavailable(w, "read communication pair")
		return
	}
	from, foundFrom := policies.byCode(req.URL.Query().Get("from"))
	to, foundTo := policies.byCode(req.URL.Query().Get("to"))
	if !foundFrom || !foundTo || from.Code == to.Code {
		failure(w, http.StatusBadRequest, "请选择两名不同的启用员工")
		return
	}
	mask, source := policies.effective(from, to)
	_, overridden := policies.pairOverride(from.Code, to.Code)
	reply(w, http.StatusOK, map[string]any{
		"mask": mask, "policySource": source, "overridden": overridden,
		"protected": from.systemAdmin || to.systemAdmin,
	})
}

func (s service) setCommunicationPair(w http.ResponseWriter, req *http.Request, user cases.Identity) {
	var input struct {
		From    string `json:"from"`
		To      string `json:"to"`
		Mask    *int   `json:"mask"`
		Inherit bool   `json:"inherit"`
	}
	if !readJSON(w, req, &input) {
		return
	}
	if !validPairSetting(input.Mask, input.Inherit) {
		failure(w, http.StatusBadRequest, "请选择有效的权限设置")
		return
	}
	s.changeCommunication(w, req, user, authorization.ManageCommunicationPairs, func(ctx context.Context, tx pgx.Tx, _ directoryPerson) error {
		if err := savePairPolicy(ctx, tx, input.From, input.To, input.Mask, ""); err != nil {
			return err
		}
		pair := input.From + " ↔ " + input.To
		if input.Inherit {
			return audit(ctx, tx, user, "communication_pair_reset", pair)
		}
		return audit(ctx, tx, user, "communication_pair_save", fmt.Sprintf("%s（权限值 %d）", pair, *input.Mask))
	})
}

func savePairPolicy(ctx context.Context, tx pgx.Tx, from, to string, mask *int, department string) error {
	if from == "" || to == "" || from == to {
		return errInvalidDirectoryTarget
	}
	first, second := from, to
	if first > second {
		first, second = second, first
	}
	rows, err := tx.Query(ctx, `SELECT p.system_admin FROM pilot_directory_person p
	    WHERE p.code IN ($1,$2) AND p.account_enabled
	      AND (EXISTS (SELECT 1 FROM workbench_password w WHERE w.account_code = p.code)) = $3
	      AND ($4 = '' OR p.department = $4)
	    ORDER BY p.code FOR SHARE`, first, second, formalIdentity(ctx), department)
	if err != nil {
		return err
	}
	systemAdmins, err := pgx.CollectRows(rows, pgx.RowTo[bool])
	if err != nil {
		return err
	}
	if len(systemAdmins) != 2 {
		return errInvalidDirectoryTarget
	}
	if systemAdmins[0] || systemAdmins[1] {
		return errProtectedPair
	}
	if mask == nil {
		_, err = tx.Exec(ctx, "DELETE FROM pilot_person_communication WHERE first_code=$1 AND second_code=$2", first, second)
		return err
	}
	effectiveMask := *mask
	if first != from {
		effectiveMask = reverseMask(effectiveMask)
	}
	_, err = tx.Exec(ctx, `INSERT INTO pilot_person_communication (first_code,second_code,mask) VALUES ($1,$2,$3)
	    ON CONFLICT (first_code,second_code) DO UPDATE SET mask=EXCLUDED.mask`, first, second, effectiveMask)
	return err
}
