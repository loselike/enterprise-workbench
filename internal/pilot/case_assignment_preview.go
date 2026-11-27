package pilot

import (
	"net/http"
	"strings"

	"github.com/xuri/excelize/v2"

	"workbench.local/workbench/internal/cases"
	"workbench.local/workbench/internal/cases/store"
)

type assignmentPreviewRow struct {
	assignmentItem
	Line     int    `json:"line,omitempty"`
	SourceID string `json:"sourceId,omitempty"`
	Serial   string `json:"serial,omitempty"`
	Batch    string `json:"batch,omitempty"`
	Previous string `json:"previous,omitempty"`
	Error    string `json:"error,omitempty"`
}

func (s service) previewAssignmentBatch(w http.ResponseWriter, req *http.Request, user cases.Identity) {
	var input assignmentInput
	if !readJSON(w, req, &input) {
		return
	}
	if input.Mode != "batch" || !validAssignment(input) {
		failure(w, http.StatusBadRequest, "请选择 1 至 50 条不重复的案件及本部门员工")
		return
	}
	allowed, err := assignmentPeople(req.Context(), s.db, user.Department, false)
	if err != nil {
		unavailable(w, "read assignment candidates")
		return
	}
	rows := make([]assignmentPreviewRow, 0, len(input.Items))
	for _, item := range input.Items {
		if !knownAssignee(allowed, item.Assignee) {
			failure(w, http.StatusBadRequest, "请选择本部门已启用且获准接案的员工")
			return
		}
		rows = append(rows, assignmentPreviewRow{assignmentItem: item})
	}
	s.replyAssignmentPreview(w, req, user, rows)
}

func (s service) replyAssignmentPreview(w http.ResponseWriter, req *http.Request, user cases.Identity, rows []assignmentPreviewRow) {
	ids := make([]string, 0, len(rows))
	for _, row := range rows {
		if row.Error == "" {
			ids = append(ids, row.CaseID)
		}
	}
	items, err := store.New(s.db).AssignmentCandidates(req.Context(), store.AssignmentCandidatesParams{ScopeKey: user.Department, Ids: ids})
	if err != nil {
		unavailable(w, "preview assignment cases")
		return
	}
	candidates := make(map[string]store.AssignmentCandidatesRow, len(items))
	for _, item := range items {
		candidates[item.ID] = item
	}
	for i := range rows {
		row := &rows[i]
		if row.Error != "" {
			continue
		}
		item, ok := candidates[row.CaseID]
		if !ok {
			row.Error = "案件不存在或不在当前部门范围"
			continue
		}
		row.SourceID, row.Serial, row.Batch, row.Previous = item.SourceCaseID, item.CaseSerial, item.SourceBatchCode, item.CurrentAssignee
		if row.Previous != "" {
			row.Error = "案件已分案"
		}
	}
	reply(w, http.StatusOK, rows)
}

var rosterHeaders = []any{"个案序列号", "员工编号"}

func (s service) assignmentRosterTemplate(w http.ResponseWriter, _ *http.Request, _ cases.Identity) {
	book := excelize.NewFile()
	defer book.Close()
	sheet := book.GetSheetName(0)
	if err := book.SetSheetRow(sheet, "A1", &rosterHeaders); err != nil {
		unavailable(w, "write assignment roster template")
		return
	}
	content, err := book.WriteToBuffer()
	if err != nil {
		unavailable(w, "encode assignment roster template")
		return
	}
	w.Header().Set("Content-Type", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet")
	w.Header().Set("Content-Disposition", `attachment; filename="assignment-roster.xlsx"`)
	_, _ = w.Write(content.Bytes())
}

func (s service) previewAssignmentRoster(w http.ResponseWriter, req *http.Request, user cases.Identity) {
	book, ok := readWorkbook(w, req)
	if !ok {
		return
	}
	defer book.Close()
	sheets := book.GetSheetList()
	if len(sheets) != 1 {
		failure(w, http.StatusBadRequest, "名单须包含一个工作表")
		return
	}
	cells, err := book.GetRows(sheets[0])
	if err != nil || len(cells) < 2 || len(cells) > assignmentLimit+1 || len(cells[0]) != 2 ||
		cells[0][0] != rosterHeaders[0] || cells[0][1] != rosterHeaders[1] {
		failure(w, http.StatusBadRequest, "请使用分案名单模板，填写 1 至 50 行")
		return
	}
	rows := make([]assignmentPreviewRow, len(cells)-1)
	serials := make([]string, 0, len(rows))
	counts := make(map[string]int, len(rows))
	allowed, err := assignmentPeople(req.Context(), s.db, user.Department, false)
	if err != nil {
		unavailable(w, "read roster candidates")
		return
	}
	for i, cols := range cells[1:] {
		row := &rows[i]
		row.Line = i + 2
		if len(cols) != 2 {
			row.Error = "请填写个案序列号和员工编号"
			continue
		}
		row.Serial, row.Assignee = strings.TrimSpace(cols[0]), strings.TrimSpace(cols[1])
		if row.Serial == "" || len(row.Serial) > 160 {
			row.Error = "请填写有效个案序列号"
			continue
		}
		counts[row.Serial]++
		if !knownAssignee(allowed, row.Assignee) {
			row.Error = "员工不在本部门可分案名单"
			continue
		}
		serials = append(serials, row.Serial)
	}
	entries, err := store.New(s.db).ResolveRosterCases(req.Context(), store.ResolveRosterCasesParams{ScopeKey: user.Department, Serials: serials})
	if err != nil {
		unavailable(w, "resolve assignment roster")
		return
	}
	bySerial := make(map[string]string, len(entries))
	for _, entry := range entries {
		bySerial[entry.CaseSerial] = entry.ID
	}
	for i := range rows {
		row := &rows[i]
		switch {
		case counts[row.Serial] > 1:
			row.Error = "名单内个案序列号重复"
		case row.Error != "":
			continue
		case bySerial[row.Serial] == "":
			row.Error = "本部门未找到该个案序列号"
		default:
			row.CaseID = bySerial[row.Serial]
		}
	}
	s.replyAssignmentPreview(w, req, user, rows)
}
