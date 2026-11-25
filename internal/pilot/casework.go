package pilot

import (
	"errors"
	"net/http"
	"regexp"
	"strings"

	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/xuri/excelize/v2"

	"workbench.local/workbench/internal/cases"
)

type caseRow struct {
	ID       string  `json:"id"`
	SourceID string  `json:"sourceId"`
	Serial   string  `json:"serial"`
	Batch    string  `json:"batch"`
	Assignee *string `json:"assignee"`
}

func (s service) listCases(w http.ResponseWriter, req *http.Request, user cases.Identity) {
	search := strings.TrimSpace(req.URL.Query().Get("q"))
	if len(search) > 160 {
		failure(w, http.StatusBadRequest, "查询条件过长")
		return
	}
	rows, err := s.db.Query(req.Context(), `SELECT c.id, c.source_case_id, c.case_serial,
	        b.source_batch_code, c.current_assignee
	    FROM collection_case c JOIN import_batch b ON b.id = c.batch_id
	    WHERE c.scope_key = $1 AND ($2 = '' OR strpos(lower(c.case_serial), lower($2)) > 0
	        OR strpos(lower(c.source_case_id), lower($2)) > 0 OR strpos(lower(b.source_batch_code), lower($2)) > 0)
	    ORDER BY c.id LIMIT 100`, user.Department, search)
	if err != nil {
		unavailable(w, "list cases")
		return
	}
	items, err := pgx.CollectRows(rows, pgx.RowToStructByPos[caseRow])
	if err != nil {
		unavailable(w, "decode cases")
		return
	}
	reply(w, http.StatusOK, items)
}

var errUnchanged = errors.New("ownership unchanged")

func (s service) assign(w http.ResponseWriter, req *http.Request, user cases.Identity) {
	var input struct {
		Assignee string `json:"assignee"`
	}
	if !readJSON(w, req, &input) {
		return
	}
	switch {
	case user.Department == "team-a" && (input.Assignee == "DEMO-AGENT-1" || input.Assignee == "DEMO-AGENT-2"):
	case user.Department == "team-b" && (input.Assignee == "DEMO-AGENT-3" || input.Assignee == "DEMO-AGENT-4"):
	default:
		failure(w, http.StatusBadRequest, "请选择本部门的演示人员")
		return
	}
	ctx := req.Context()
	caseID := chi.URLParam(req, "caseID")
	task := "PILOT-TASK-" + newUUID().String()
	err := pgx.BeginFunc(ctx, s.db, func(tx pgx.Tx) error {
		var previous *string
		if err := tx.QueryRow(ctx, `
		    SELECT current_assignee FROM collection_case WHERE id = $1 AND scope_key = $2 FOR UPDATE`,
			caseID, user.Department).Scan(&previous); err != nil {
			return err
		}
		if previous != nil && *previous == input.Assignee {
			return errUnchanged
		}
		if _, err := tx.Exec(ctx, "UPDATE collection_case SET current_assignee = $2 WHERE id = $1", caseID, input.Assignee); err != nil {
			return err
		}
		if _, err := tx.Exec(ctx, `INSERT INTO assignment_history
		    (id, case_id, source_task_id, previous_assignee, assigned_assignee, assigned_at)
		    VALUES ($1, $2, $1, $3, $4, clock_timestamp())`, task, caseID, previous, input.Assignee); err != nil {
			return err
		}
		return audit(ctx, tx, user, "case_assign", task)
	})
	switch {
	case errors.Is(err, pgx.ErrNoRows):
		failure(w, http.StatusNotFound, "案件不存在")
	case errors.Is(err, errUnchanged):
		failure(w, http.StatusConflict, "案件已分配给此人")
	case err != nil:
		unavailable(w, "assign case")
	default:
		reply(w, http.StatusCreated, map[string]string{"taskId": task})
	}
}

type importRow struct {
	Line   int    `json:"line"`
	ID     string `json:"id"`
	Serial string `json:"serial"`
	Error  string `json:"error,omitempty"`
}

var demoID = regexp.MustCompile(`^DEMO-[A-Z0-9-]{1,48}$`)

func (s service) caseTemplate(w http.ResponseWriter, _ *http.Request, _ cases.Identity) {
	book := excelize.NewFile()
	defer book.Close()
	sheet := book.GetSheetName(0)
	values := [][]any{{"原案件ID", "个案序列号"}, {"DEMO-CASE-IMPORT-1", "DEMO-SERIAL-IMPORT-1"}}
	for i, row := range values {
		cell, _ := excelize.CoordinatesToCellName(1, i+1)
		if err := book.SetSheetRow(sheet, cell, &row); err != nil {
			unavailable(w, "write case template")
			return
		}
	}
	contents, err := book.WriteToBuffer()
	if err != nil {
		unavailable(w, "encode case template")
		return
	}
	w.Header().Set("Content-Type", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet")
	w.Header().Set("Content-Disposition", `attachment; filename="demo-case-import.xlsx"`)
	_, _ = w.Write(contents.Bytes())
}

func readWorkbook(w http.ResponseWriter, req *http.Request) (*excelize.File, bool) {
	book, err := excelize.OpenReader(http.MaxBytesReader(w, req.Body, 1<<20),
		excelize.Options{UnzipSizeLimit: 8 << 20, UnzipXMLSizeLimit: 1 << 20, RawCellValue: true})
	if err != nil {
		failure(w, http.StatusBadRequest, "请上传不超过 1 MB 的演示 XLSX")
		return nil, false
	}
	return book, true
}

func (s service) caseRows(w http.ResponseWriter, req *http.Request, user cases.Identity) ([]importRow, bool) {
	book, ok := readWorkbook(w, req)
	if !ok {
		return nil, false
	}
	defer book.Close()
	sheets := book.GetSheetList()
	if len(sheets) != 1 {
		failure(w, http.StatusBadRequest, "请使用只有一个工作表的演示导入模板")
		return nil, false
	}
	rows, err := book.GetRows(sheets[0])
	if err != nil || len(rows) < 2 || len(rows) > 101 || len(rows[0]) != 2 ||
		rows[0][0] != "原案件ID" || rows[0][1] != "个案序列号" {
		failure(w, http.StatusBadRequest, "请使用演示导入模板并填写 1 至 100 行")
		return nil, false
	}
	seen := make(map[string]bool)
	items := make([]importRow, 0, len(rows)-1)
	for i, columns := range rows[1:] {
		item := importRow{Line: i + 2}
		if len(columns) == 2 {
			item.ID, item.Serial = strings.TrimSpace(columns[0]), strings.TrimSpace(columns[1])
		}
		switch {
		case !demoID.MatchString(item.ID) || !demoID.MatchString(item.Serial):
			item.Error = "两列都须使用 DEMO- 开头的合成编号"
			// Do not return the contents of an accidentally uploaded production record.
			item.ID, item.Serial = "", ""
		case seen[item.Serial]:
			item.Error = "文件内个案序列号重复"
		default:
			seen[item.Serial] = true
		}
		items = append(items, item)
	}
	serials := make([]string, 0, len(seen))
	for serial := range seen {
		serials = append(serials, serial)
	}
	existing, err := s.db.Query(req.Context(), `SELECT case_serial FROM collection_case
	    WHERE scope_key = $1 AND case_serial = ANY($2::text[])`, user.Department, serials)
	if err != nil {
		unavailable(w, "check import duplicates")
		return nil, false
	}
	duplicate, err := pgx.CollectRows(existing, pgx.RowTo[string])
	if err != nil {
		unavailable(w, "decode import duplicates")
		return nil, false
	}
	clear(seen)
	for _, serial := range duplicate {
		seen[serial] = true
	}
	for i := range items {
		if items[i].Error == "" && seen[items[i].Serial] {
			items[i].Error = "本部门已存在该个案序列号"
		}
	}
	return items, true
}

func (s service) previewCases(w http.ResponseWriter, req *http.Request, user cases.Identity) {
	if rows, ok := s.caseRows(w, req, user); ok {
		reply(w, http.StatusOK, rows)
	}
}

func (s service) importCases(w http.ResponseWriter, req *http.Request, user cases.Identity) {
	rows, ok := s.caseRows(w, req, user)
	if !ok {
		return
	}
	for _, row := range rows {
		if row.Error != "" {
			failure(w, http.StatusConflict, "导入内容存在错误，请重新预览")
			return
		}
	}
	ctx := req.Context()
	batch := "PILOT-BATCH-" + newUUID().String()
	err := pgx.BeginFunc(ctx, s.db, func(tx pgx.Tx) error {
		if _, err := tx.Exec(ctx, `INSERT INTO import_batch (id, source_system, source_batch_code)
		    VALUES ($1, 'PILOT', $1)`, batch); err != nil {
			return err
		}
		for _, row := range rows {
			if _, err := tx.Exec(ctx, `INSERT INTO collection_case
			    (id, batch_id, source_system, source_case_id, case_serial, scope_key)
			    VALUES ($1, $2, 'PILOT', $3, $4, $5)`,
				newUUID().String(), batch, row.ID, row.Serial, user.Department); err != nil {
				return err
			}
		}
		return audit(ctx, tx, user, "case_import", batch)
	})
	var constraint *pgconn.PgError
	switch {
	case errors.As(err, &constraint) && constraint.Code == "23505":
		failure(w, http.StatusConflict, "案件已由另一操作导入，请重新预览")
	case err != nil:
		unavailable(w, "commit case import")
	default:
		reply(w, http.StatusCreated, map[string]any{"batch": batch, "count": len(rows)})
	}
}
