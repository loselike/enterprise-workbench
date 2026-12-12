package pilot

import (
	"context"
	"crypto/sha256"
	"errors"
	"fmt"
	"net/http"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"

	"workbench.local/workbench/internal/authorization"
	"workbench.local/workbench/internal/cases"
	"workbench.local/workbench/internal/cases/store"
	performance "workbench.local/workbench/internal/performance/store"
)

func (s service) homeAccess(w http.ResponseWriter, req *http.Request, user cases.Identity) {
	ctx := req.Context()
	account := accountAccess(ctx)
	access, err := loadBusinessAccess(ctx, s.db, false)
	if err != nil {
		unavailable(w, "read workspace access")
		return
	}
	super := s.performanceAdministrator(account)
	ctx = context.WithValue(ctx, performanceAdminKey{}, super)
	settlement, err := performancePermission(ctx, performance.New(s.db), user, authorization.ManageSettlements, false)
	if err != nil {
		unavailable(w, "read settlement access")
		return
	}
	canRead := func(permissions ...string) bool {
		return access.allowsPerformance(user.Department, super, permissions...)
	}
	detail := canRead(performanceDetailPermission)
	cpms := canRead(cpmsImportPermission, cpmsWithdrawPermission)
	w.Header().Set("Cache-Control", "no-store")
	reply(w, 200, map[string]any{
		"key":   fmt.Sprintf("%x", sha256.Sum256([]byte(user.Department+"\x00"+account.Code))),
		"admin": account.SystemAdmin, "audit": account.AuditReader,
		"assign":      access.canCase(user.Department, caseAssignPermission),
		"importCases": access.canCase(user.Department, caseImportPermission),
		"settlement":  settlement, "detail": detail, "cpms": cpms,
	})
}

type followupItem struct {
	ID       string    `json:"id"`
	CaseID   string    `json:"caseId"`
	SourceID string    `json:"sourceId"`
	Title    string    `json:"title"`
	DueAt    time.Time `json:"dueAt"`
}

func (s service) followups(w http.ResponseWriter, req *http.Request, user cases.Identity) {
	offset, ok := assignmentPage(w, req, 12)
	if !ok {
		return
	}
	ctx := req.Context()
	rows, err := store.New(s.db).ListFollowups(ctx, store.ListFollowupsParams{Department: user.Department, OwnerCode: accountAccess(ctx).Code, StartAt: offset})
	if err != nil {
		unavailable(w, "read personal followups")
		return
	}
	items := make([]followupItem, 0, len(rows))
	var total, overdue int64
	for _, r := range rows {
		total, overdue = r.Total, r.Overdue
		items = append(items, followupItem{r.FID, r.CaseID, r.SourceCaseID, r.Title, r.DueAt.Time})
	}
	w.Header().Set("Cache-Control", "no-store")
	reply(w, 200, map[string]any{"items": items, "total": total, "overdue": overdue, "now": time.Now()})
}

func (s service) changeFollowup(w http.ResponseWriter, req *http.Request, user cases.Identity) {
	var input struct {
		CaseID, Title, Action, ID string
		DueAt                     time.Time
	}
	if !readJSONLimit(w, req, &input, 4096) {
		return
	}
	input.Title = strings.TrimSpace(input.Title)
	if input.CaseID == "" || len(input.CaseID) > 512 {
		failure(w, 400, "请指定本人案件")
		return
	}
	switch input.Action {
	case "create":
		if !validActivationField(input.Title, 80) || !input.DueAt.After(time.Now()) || input.DueAt.Year() > 9999 {
			failure(w, 400, "请填写 1–80 字的跟进事项，并选择将来的截止时间")
			return
		}
	case "done", "cancelled":
		var id pgtype.UUID
		if len(input.ID) != 36 || id.Scan(input.ID) != nil {
			failure(w, 400, "请选择有效待办")
			return
		}
	default:
		failure(w, 400, "请选择待办操作")
		return
	}
	ctx := req.Context()
	owner := accountAccess(ctx).Code
	var id string
	err := pgx.BeginFunc(ctx, s.db, func(tx pgx.Tx) error {
		q := store.New(tx)
		_, err := q.LockPersonalCase(ctx, store.LockPersonalCaseParams{Department: user.Department, CaseID: input.CaseID, OwnerCode: owner})
		if err != nil {
			return err
		}
		if input.Action == "create" {
			id, err = q.AddFollowup(ctx, store.AddFollowupParams{CaseID: input.CaseID, Department: user.Department, OwnerCode: owner, Title: input.Title, DueAt: pgtype.Timestamptz{Time: input.DueAt, Valid: true}})
		} else {
			id, err = q.CloseFollowup(ctx, store.CloseFollowupParams{TaskID: input.ID, CaseID: input.CaseID, Department: user.Department, OwnerCode: owner, Outcome: input.Action})
		}
		if err != nil {
			return err
		}
		return audit(ctx, tx, user, "case_followup_"+input.Action, id)
	})
	if errors.Is(err, pgx.ErrNoRows) {
		failure(w, 409, "归属或待办状态已变化，每案仅可保留一条未完成待办，请刷新核对")
		return
	}
	if err != nil {
		unavailable(w, "change personal followup")
		return
	}
	reply(w, 200, map[string]string{"id": id})
}
