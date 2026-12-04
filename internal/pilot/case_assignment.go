package pilot

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"net/http"
	"slices"
	"strings"

	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"

	"workbench.local/workbench/internal/cases"
	"workbench.local/workbench/internal/cases/store"
)

const assignmentLimit = 50

var (
	errInvalidAssignee     = errors.New("assignee unavailable")
	errUnchanged           = errors.New("ownership unchanged")
	errCaseAlreadyAssigned = errors.New("case no longer pending")
	errAssignmentReplay    = errors.New("assignment request differs from original")
)

type assignmentItem struct {
	CaseID   string `json:"caseId"`
	Assignee string `json:"assignee"`
}

type assignmentInput struct {
	Items     []assignmentItem `json:"items"`
	Mode      string           `json:"mode"`
	RequestID string           `json:"requestId,omitempty"`
}

func demoCaseAssignees(department string) []string {
	switch department {
	case "team-a":
		return []string{"DEMO-AGENT-1", "DEMO-AGENT-2"}
	case "team-b":
		return []string{"DEMO-AGENT-3", "DEMO-AGENT-4"}
	default:
		return nil
	}
}

func assignmentPeople(ctx context.Context, db policyReader, department string, lock bool) ([]assignmentPerson, error) {
	if !formalIdentity(ctx) {
		people := []assignmentPerson{}
		for _, code := range demoCaseAssignees(department) {
			people = append(people, assignmentPerson{Code: code, Name: code})
		}
		return people, nil
	}
	query := `SELECT p.code,p.name,0::bigint FROM pilot_directory_person p
		JOIN workbench_password w ON w.account_code=p.code
		WHERE p.department=$1 AND p.account_enabled AND p.case_assignee ORDER BY p.code`
	if lock {
		query += " FOR SHARE OF p"
	}
	rows, err := db.Query(ctx, query, department)
	if err != nil {
		return nil, err
	}
	return pgx.CollectRows(rows, pgx.RowToStructByPos[assignmentPerson])
}

func knownAssignee(people []assignmentPerson, code string) bool {
	return slices.ContainsFunc(people, func(person assignmentPerson) bool { return person.Code == code })
}

func validAssignment(input assignmentInput) bool {
	if len(input.Items) == 0 || len(input.Items) > assignmentLimit || (input.Mode != "batch" && input.Mode != "roster") {
		return false
	}
	seen := make(map[string]bool, len(input.Items))
	for _, item := range input.Items {
		if item.CaseID == "" || len(item.CaseID) > 96 || seen[item.CaseID] || (item.Assignee == "" || len(item.Assignee) > 160) ||
			(input.Mode == "batch" && item.Assignee != input.Items[0].Assignee) {
			return false
		}
		seen[item.CaseID] = true
	}
	return true
}

func (s service) assign(w http.ResponseWriter, req *http.Request, user cases.Identity) {
	var input struct {
		Assignee string `json:"assignee"`
	}
	if !readJSON(w, req, &input) {
		return
	}
	if input.Assignee == "" || len(input.Assignee) > 160 {
		failure(w, http.StatusBadRequest, "请选择本部门可接案员工")
		return
	}
	taskID := "PILOT-TASK-" + newUUID().String()
	item := assignmentItem{CaseID: chi.URLParam(req, "caseID"), Assignee: input.Assignee}
	err := s.saveAssignments(req.Context(), user, taskID, "manual", []assignmentItem{item})
	respondAssignment(w, taskID, 1, err)
}

func (s service) submitAssignmentBatch(w http.ResponseWriter, req *http.Request, user cases.Identity) {
	var input assignmentInput
	if !readJSON(w, req, &input) {
		return
	}
	var requestID pgtype.UUID
	if !validAssignment(input) || requestID.Scan(input.RequestID) != nil || !requestID.Valid {
		failure(w, http.StatusBadRequest, "请选择 1 至 50 条不重复的案件及本部门员工")
		return
	}
	taskID := "PILOT-TASK-" + requestID.String()
	err := s.saveAssignments(req.Context(), user, taskID, input.Mode, input.Items)
	respondAssignment(w, taskID, len(input.Items), err)
}

func (s service) saveAssignments(ctx context.Context, user cases.Identity, taskID, mode string, items []assignmentItem) error {
	slices.SortFunc(items, func(a, b assignmentItem) int { return strings.Compare(a.CaseID, b.CaseID) })
	serialized, err := json.Marshal(items)
	if err != nil {
		return err
	}
	sum := sha256.Sum256(serialized)
	fingerprint := hex.EncodeToString(sum[:])
	ids := make([]string, 0, len(items))
	for _, item := range items {
		ids = append(ids, item.CaseID)
	}

	return pgx.BeginFunc(ctx, s.db, func(tx pgx.Tx) error {
		if err := requireCasePermission(ctx, tx, user.Department, caseAssignPermission, true); err != nil {
			return err
		}
		q := store.New(tx)
		created, err := q.CreateAssignmentTask(ctx, store.CreateAssignmentTaskParams{
			ScopeKey: user.Department, ID: taskID, Mode: mode, Actor: user.Name, Fingerprint: fingerprint,
		})
		if err != nil {
			return err
		}
		// A retry with the same request ID returns the existing task instead of reassigning cases.
		if created == 0 {
			task, err := q.ReadAssignmentTask(ctx, store.ReadAssignmentTaskParams{ScopeKey: user.Department, ID: taskID})
			if err != nil {
				return err
			}
			if task.Mode != mode || task.Actor != user.Name || task.Fingerprint != fingerprint {
				return errAssignmentReplay
			}
			return nil
		}
		people, err := assignmentPeople(ctx, tx, user.Department, true)
		if err != nil {
			return err
		}
		for _, item := range items {
			if !knownAssignee(people, item.Assignee) {
				return errInvalidAssignee
			}
		}
		locked, err := q.LockAssignmentCases(ctx, store.LockAssignmentCasesParams{ScopeKey: user.Department, Ids: ids})
		if err != nil {
			return err
		}
		if len(locked) != len(items) {
			return pgx.ErrNoRows
		}
		previous := make(map[string]string, len(locked))
		for _, row := range locked {
			if row.CurrentAssignee != "" {
				if mode != "manual" {
					return errCaseAlreadyAssigned
				}
				if err := requireCasePermission(ctx, tx, user.Department, caseReassignPermission, false); err != nil {
					return err
				}
			}
			previous[row.ID] = row.CurrentAssignee
		}
		for _, item := range items {
			if previous[item.CaseID] == item.Assignee {
				return errUnchanged
			}
			if err := q.UpdateCaseAssignee(ctx, store.UpdateCaseAssigneeParams{ScopeKey: user.Department, ID: item.CaseID,
				Assignee: pgtype.Text{String: item.Assignee, Valid: true}}); err != nil {
				return err
			}
			if err := q.AppendAssignmentHistory(ctx, store.AppendAssignmentHistoryParams{
				ID: "PILOT-ASSIGN-" + newUUID().String(), CaseID: item.CaseID, TaskID: taskID,
				PreviousAssignee: previous[item.CaseID], AssignedAssignee: item.Assignee,
			}); err != nil {
				return err
			}
		}
		return audit(ctx, tx, user, "case_assign", taskID)
	})
}

func respondAssignment(w http.ResponseWriter, taskID string, total int, err error) {
	switch {
	case errors.Is(err, errCasePermission):
		failure(w, http.StatusForbidden, "当前账号没有本部门的分案或改派权限")
	case errors.Is(err, pgx.ErrNoRows):
		failure(w, http.StatusNotFound, "案件不存在或不在当前部门范围")
	case errors.Is(err, errInvalidAssignee):
		failure(w, http.StatusBadRequest, "请选择本部门已启用且获准接案的员工")
	case errors.Is(err, errUnchanged):
		failure(w, http.StatusConflict, "案件已分配给此人")
	case errors.Is(err, errCaseAlreadyAssigned):
		failure(w, http.StatusConflict, "部分案件已分案，请重新选择待分案案件")
	case errors.Is(err, errAssignmentReplay):
		failure(w, http.StatusConflict, "该提交编号已用于其他分案，请重新预览")
	case err != nil:
		unavailable(w, "save assignment task")
	default:
		reply(w, http.StatusCreated, map[string]any{"taskId": taskID, "total": total})
	}
}
