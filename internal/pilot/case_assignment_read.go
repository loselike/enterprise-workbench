package pilot

import (
	"errors"
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5"

	"workbench.local/workbench/internal/cases"
	"workbench.local/workbench/internal/cases/store"
)

type assignmentPerson struct {
	Code     string `json:"code"`
	Name     string `json:"name"`
	Assigned int64  `json:"assigned"`
}

func (s service) assignmentWorkspace(w http.ResponseWriter, req *http.Request, user cases.Identity) {
	q := store.New(s.db)
	stats, err := q.AssignmentStats(req.Context(), user.Department)
	if err != nil {
		unavailable(w, "count department assignments")
		return
	}
	today, err := q.CasesAssignedToday(req.Context(), user.Department)
	if err != nil {
		unavailable(w, "count cases assigned today")
		return
	}
	var pending, total int64
	counts := make(map[string]int64, len(stats))
	for _, item := range stats {
		counts[item.Assignee] = item.Total
		total += item.Total
	}
	pending = counts[""]
	people, err := assignmentPeople(req.Context(), s.db, user.Department, false)
	if err != nil {
		unavailable(w, "list assignment people")
		return
	}
	for i := range people {
		people[i].Assigned = counts[people[i].Code]
	}
	reply(w, http.StatusOK, map[string]any{"total": total, "pending": pending, "assignedToday": today, "people": people})
}

func (s service) listAssignmentPeople(w http.ResponseWriter, req *http.Request, user cases.Identity) {
	people, err := assignmentPeople(req.Context(), s.db, user.Department, false)
	if err != nil {
		unavailable(w, "list assignment candidates")
		return
	}
	reply(w, http.StatusOK, people)
}

const taskPageSize = 12
const taskDetailPageSize = 100

type assignmentTaskListItem struct {
	ID    string    `json:"id"`
	Mode  string    `json:"mode"`
	Actor string    `json:"actor"`
	At    time.Time `json:"at"`
	Total int64     `json:"total"`
}

func assignmentPage(w http.ResponseWriter, req *http.Request, size int32) (int32, bool) {
	return pageOffset(w, req.URL.Query().Get("page"), size)
}

func pageOffset(w http.ResponseWriter, value string, size int32) (int32, bool) {
	if value == "" {
		return 0, true
	}
	page, err := strconv.ParseInt(value, 10, 32)
	if err != nil || page < 1 || page > 1_000_000 {
		failure(w, http.StatusBadRequest, "请输入有效页码")
		return 0, false
	}
	return (int32(page) - 1) * size, true
}

func (s service) listAssignmentTasks(w http.ResponseWriter, req *http.Request, user cases.Identity) {
	offset, ok := assignmentPage(w, req, taskPageSize)
	if !ok {
		return
	}
	keyword := strings.TrimSpace(req.URL.Query().Get("q"))
	if len(keyword) > 160 {
		failure(w, http.StatusBadRequest, "查询条件过长")
		return
	}
	items, err := store.New(s.db).ListAssignmentTasks(req.Context(), store.ListAssignmentTasksParams{
		ScopeKey: user.Department, Keyword: keyword, StartAt: offset,
	})
	if err != nil {
		unavailable(w, "list assignment tasks")
		return
	}
	rows := make([]assignmentTaskListItem, 0, min(len(items), taskPageSize))
	for _, item := range items[:min(len(items), taskPageSize)] {
		rows = append(rows, assignmentTaskListItem{ID: item.ID, Mode: item.Mode, Actor: item.Actor, At: item.ExecutedAt.Time, Total: item.Total})
	}
	reply(w, http.StatusOK, map[string]any{"rows": rows, "hasNext": len(items) > taskPageSize})
}

type assignmentTaskCase struct {
	CaseID   string    `json:"caseId"`
	SourceID string    `json:"sourceId"`
	Serial   string    `json:"serial"`
	Current  string    `json:"current"`
	Previous string    `json:"previous"`
	Assignee string    `json:"assignee"`
	At       time.Time `json:"at"`
}

func (s service) assignmentTaskDetail(w http.ResponseWriter, req *http.Request, user cases.Identity) {
	offset, ok := assignmentPage(w, req, taskDetailPageSize)
	if !ok {
		return
	}
	id := chi.URLParam(req, "taskID")
	q := store.New(s.db)
	task, err := q.ReadAssignmentTask(req.Context(), store.ReadAssignmentTaskParams{ScopeKey: user.Department, ID: id})
	if errors.Is(err, pgx.ErrNoRows) {
		failure(w, http.StatusNotFound, "分案任务不存在")
		return
	}
	if err != nil {
		unavailable(w, "read assignment task")
		return
	}
	items, err := q.AssignmentTaskDetails(req.Context(), store.AssignmentTaskDetailsParams{
		ScopeKey: user.Department, TaskID: id, StartAt: offset,
	})
	if err != nil {
		unavailable(w, "read assignment task details")
		return
	}
	rows := make([]assignmentTaskCase, 0, min(len(items), taskDetailPageSize))
	for _, item := range items[:min(len(items), taskDetailPageSize)] {
		rows = append(rows, assignmentTaskCase{CaseID: item.CaseID, SourceID: item.SourceCaseID, Serial: item.CaseSerial,
			Current: item.CurrentAssignee, Previous: item.PreviousAssignee, Assignee: item.AssignedAssignee, At: item.AssignedAt.Time})
	}
	reply(w, http.StatusOK, map[string]any{"id": id, "mode": task.Mode, "actor": task.Actor,
		"at": task.ExecutedAt.Time, "rows": rows, "hasNext": len(items) > taskDetailPageSize})
}
