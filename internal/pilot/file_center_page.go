package pilot

import (
	"net/http"
	"slices"
	"strconv"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"

	"workbench.local/workbench/internal/cases"
)

// The type categories match the directory's display filters. This query is
// applied only after the view's existing visibility and directory conditions.
const fileTypeOrder = `CASE
	WHEN f.kind='folder' THEN 'folder'
	WHEN lower(f.name) ~ '\.docx?$' THEN 'word'
	WHEN lower(f.name) ~ '\.xlsx?$' THEN 'spreadsheet'
	WHEN lower(f.name) ~ '\.pdf$' THEN 'pdf'
	ELSE 'other' END`

func (s service) fileCenterPage(w http.ResponseWriter, req *http.Request, user cases.Identity, view, parent, conditions string) {
	params := req.URL.Query()
	size, err := strconv.Atoi(params.Get("size"))
	if err != nil || !slices.Contains([]int{20, 50, 100}, size) {
		failure(w, http.StatusBadRequest, "请选择有效的分页大小")
		return
	}
	offset, ok := assignmentPage(w, req, int32(size))
	if !ok {
		return
	}
	search, ok := recentSearch(w, req)
	if !ok {
		return
	}
	fileType := params.Get("type")
	var focus pgtype.UUID
	if value := params.Get("focus"); value != "" && focus.Scan(value) != nil {
		failure(w, http.StatusBadRequest, "请选择有效的文件")
		return
	}
	if !slices.Contains([]string{"", "folder", "word", "spreadsheet", "pdf", "other"}, fileType) {
		failure(w, http.StatusBadRequest, "请选择有效的文件类型")
		return
	}
	var order string
	switch params.Get("sort") {
	case "name":
		order = "lower(f.name)"
	case "kind":
		order = fileTypeOrder
	case "size":
		order = "COALESCE(f.object_size,octet_length(f.contents),0)"
	case "modifiedAt":
		order = "f.modified_at"
	default:
		failure(w, http.StatusBadRequest, "请选择有效的文件排序")
		return
	}
	var direction string
	switch params.Get("direction") {
	case "asc":
		direction = " ASC"
	case "desc":
		direction = " DESC"
	default:
		failure(w, http.StatusBadRequest, "请选择有效的文件排序方向")
		return
	}
	source := ` FROM pilot_file f ` + fileCenterJoin + `
		LEFT JOIN pilot_file_visit v ON v.file_id=f.id AND v.member=$2
		WHERE ` + fileCenterVisible + ` AND ` + conditions + `
		AND ($3::text IS NOT NULL AND $4::text IS NOT NULL)
		AND ($5::text='' OR strpos(lower(f.name),lower($5))>0)
		AND ($6::text='' OR ` + fileTypeOrder + `=$6)`

	ctx := req.Context()
	result := struct {
		Items []fileEntry `json:"items"`
		Page  int         `json:"page"`
		Total int         `json:"total"`
	}{}
	args := []any{user.Department, user.Name, view, parent, search, fileType}
	err = pgx.BeginTxFunc(ctx, s.db, pgx.TxOptions{IsoLevel: pgx.RepeatableRead, AccessMode: pgx.ReadOnly}, func(tx pgx.Tx) error {
		if err := tx.QueryRow(ctx, "SELECT count(*)"+source, args...).Scan(&result.Total); err != nil {
			return err
		}
		result.Page = min(1+int(offset)/size, max(1, (result.Total+size-1)/size))
		rows, err := tx.Query(ctx, "SELECT "+fileCenterFields+source+" ORDER BY (f.id=$9) DESC NULLS LAST,"+order+direction+",f.id LIMIT $7 OFFSET $8",
			append(args, size, (result.Page-1)*size, focus)...)
		if err != nil {
			return err
		}
		result.Items, err = pgx.CollectRows(rows, pgx.RowToStructByPos[fileEntry])
		return err
	})
	if err != nil {
		unavailable(w, "read paged file center")
		return
	}
	reply(w, http.StatusOK, result)
}
