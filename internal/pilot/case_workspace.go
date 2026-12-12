package pilot

import (
	"net/http"
	"slices"
	"strconv"
	"strings"

	"workbench.local/workbench/internal/cases"
	"workbench.local/workbench/internal/cases/store"
)

type workspaceCaseRow struct {
	caseRow
	System   string `json:"system"`
	Imported bool   `json:"imported,omitempty"`
}

type caseWorkspacePage struct {
	Rows  []workspaceCaseRow `json:"rows"`
	Total int64              `json:"total"`
	Page  int64              `json:"page"`
}

func (s service) caseWorkspace(w http.ResponseWriter, req *http.Request, user cases.Identity) {
	query := req.URL.Query()
	filters := store.ListWorkspaceCasesParams{
		ScopeKey: user.Department, Keyword: strings.TrimSpace(query.Get("q")),
		BatchCode: strings.TrimSpace(query.Get("batch")), SourceSystem: strings.TrimSpace(query.Get("system")),
		Assignee: strings.TrimSpace(query.Get("assignee")), Ownership: query.Get("ownership"), SortBy: query.Get("sort"),
	}
	if filters.Ownership == "mine" {
		filters.Assignee = accountAccess(req.Context()).Code
		if filters.Assignee == "" {
			failure(w, 403, "缺少个人工号")
			return
		}
		filters.Ownership = "assigned"
	}
	for _, value := range []string{filters.Keyword, filters.BatchCode, filters.SourceSystem, filters.Assignee} {
		if len(value) > 160 {
			failure(w, http.StatusBadRequest, "查询条件过长")
			return
		}
	}
	direction := query.Get("direction")
	if !slices.Contains([]string{"", "assigned", "unassigned", "imported"}, filters.Ownership) ||
		!slices.Contains([]string{"", "sourceId", "serial", "batch", "system", "assignee"}, filters.SortBy) ||
		!slices.Contains([]string{"", "asc", "desc"}, direction) {
		failure(w, http.StatusBadRequest, "请选择有效的筛选或排序条件")
		return
	}
	page, size := int64(1), int64(12)
	var err error
	if value := query.Get("page"); value != "" {
		page, err = strconv.ParseInt(value, 10, 32)
	}
	if err != nil || page < 1 {
		failure(w, http.StatusBadRequest, "请输入有效页码")
		return
	}
	if value := query.Get("size"); value != "" {
		size, err = strconv.ParseInt(value, 10, 32)
	}
	if err != nil || !slices.Contains([]int64{12, 24, 48}, size) {
		failure(w, http.StatusBadRequest, "每页可显示 12、24 或 48 条")
		return
	}
	filters.PageSize, filters.StartAt, filters.Descending = size, (page-1)*size, direction == "desc"
	items, err := store.New(s.db).ListWorkspaceCases(req.Context(), filters)
	if err != nil {
		unavailable(w, "query case workspace")
		return
	}
	result := caseWorkspacePage{Rows: make([]workspaceCaseRow, 0, size), Page: 1}
	for _, item := range items {
		result.Total = item.Total
		if item.Total == 0 {
			break
		}
		row := workspaceCaseRow{caseRow: caseRow{
			ID: item.ID, SourceID: item.SourceCaseID, Serial: item.CaseSerial, Batch: item.SourceBatchCode,
		}, System: item.SourceSystem, Imported: item.Imported}
		if item.CurrentAssignee != "" {
			row.Assignee = &item.CurrentAssignee
		}
		result.Rows = append(result.Rows, row)
	}
	if result.Total > 0 {
		result.Page = min(page, (result.Total-1)/size+1)
	}
	reply(w, http.StatusOK, result)
}

func (s service) caseWorkspaceOptions(w http.ResponseWriter, req *http.Request, user cases.Identity) {
	result, err := store.New(s.db).WorkspaceCaseOptions(req.Context(), user.Department)
	if err != nil {
		unavailable(w, "read case workspace filters")
		return
	}
	reply(w, http.StatusOK, map[string][]string{"systems": result.Systems, "assignees": result.Assignees})
}
