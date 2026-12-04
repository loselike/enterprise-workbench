package pilot

import (
	"context"
	"errors"
	"net/http"
	"slices"
	"strings"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"

	"workbench.local/workbench/internal/cases"
	"workbench.local/workbench/internal/cases/store"
	"workbench.local/workbench/internal/telemetry"
)

const importHistoryPageSize = 12

const importedSerialError = "本部门已存在该个案序列号"

var errRetryClaimed = errors.New("import row already retried")

type caseImportRow struct {
	Line       int32  `json:"line"`
	SourceID   string `json:"sourceId"`
	Serial     string `json:"serial"`
	Error      string `json:"error,omitempty"`
	RetryJobID string `json:"retryJobId,omitempty"`
}

type caseImportJob struct {
	ID         string     `json:"id"`
	Actor      string     `json:"actor"`
	Filename   string     `json:"filename"`
	ParentID   string     `json:"parentId,omitempty"`
	BatchID    string     `json:"batchId,omitempty"`
	CreatedAt  time.Time  `json:"createdAt"`
	FinishedAt *time.Time `json:"finishedAt,omitempty"`
	Total      int32      `json:"total"`
	Succeeded  int32      `json:"succeeded"`
	Status     string     `json:"status"`
}

func importJobView(row store.ReadImportJobRow) caseImportJob {
	job := caseImportJob{ID: row.ID, Actor: row.Actor, Filename: row.Filename, ParentID: row.ParentID,
		BatchID: row.BatchID, CreatedAt: row.CreatedAt.Time, Total: row.Total, Succeeded: row.Succeeded, Status: "ready"}
	if row.FinishedAt.Valid {
		job.FinishedAt = &row.FinishedAt.Time
		switch {
		case row.Succeeded == row.Total:
			job.Status = "success"
		case row.Succeeded == 0:
			job.Status = "failed"
		default:
			job.Status = "partial"
		}
	}
	return job
}

func (s service) listImportJobs(w http.ResponseWriter, req *http.Request, user cases.Identity) {
	offset, ok := assignmentPage(w, req, importHistoryPageSize)
	if !ok {
		return
	}
	keyword := strings.TrimSpace(req.URL.Query().Get("q"))
	status := req.URL.Query().Get("status")
	if len(keyword) > 180 {
		failure(w, http.StatusBadRequest, "查询条件过长")
		return
	}
	switch status {
	case "", "success", "partial", "failed":
	default:
		failure(w, http.StatusBadRequest, "无效的导入结果筛选")
		return
	}
	rows, err := store.New(s.db).ListImportJobs(req.Context(), store.ListImportJobsParams{
		ScopeKey: user.Department, Keyword: keyword, Status: status, StartAt: offset,
	})
	if err != nil {
		unavailable(w, "list import jobs")
		return
	}
	items := make([]caseImportJob, 0, min(len(rows), importHistoryPageSize))
	for _, row := range rows[:min(len(rows), importHistoryPageSize)] {
		items = append(items, importJobView(store.ReadImportJobRow(row)))
	}
	reply(w, http.StatusOK, map[string]any{"items": items, "hasNext": len(rows) > importHistoryPageSize})
}

func (s service) importJobDetail(w http.ResponseWriter, req *http.Request, user cases.Identity) {
	s.replyImportJob(w, req, user, chi.URLParam(req, "jobID"), http.StatusOK)
}

func (s service) replyImportJob(w http.ResponseWriter, req *http.Request, user cases.Identity, id string, status int) {
	ctx := req.Context()
	var job store.ReadImportJobRow
	var rows []store.ReadImportRowsRow
	err := pgx.BeginTxFunc(ctx, s.db, pgx.TxOptions{IsoLevel: pgx.RepeatableRead, AccessMode: pgx.ReadOnly}, func(tx pgx.Tx) error {
		queries := store.New(tx)
		var err error
		job, err = queries.ReadImportJob(ctx, store.ReadImportJobParams{ID: id, ScopeKey: user.Department, Actor: user.Name})
		if err != nil {
			return err
		}
		rows, err = queries.ReadImportRows(ctx, job.ID)
		return err
	})
	if errors.Is(err, pgx.ErrNoRows) {
		failure(w, http.StatusNotFound, "未找到导入任务")
		return
	}
	if err != nil {
		unavailable(w, "read import detail")
		return
	}
	items := make([]caseImportRow, 0, len(rows))
	for _, row := range rows {
		items = append(items, caseImportRow(row))
	}
	reply(w, status, struct {
		caseImportJob
		Rows []caseImportRow `json:"rows"`
	}{importJobView(job), items})
}

func validateImportRows(ctx context.Context, queries *store.Queries, scope string, rows []caseImportRow) error {
	counts := make(map[string]int)
	for i := range rows {
		row := &rows[i]
		row.SourceID = strings.TrimSpace(row.SourceID)
		row.Serial = strings.TrimSpace(row.Serial)
		if !demoID.MatchString(row.SourceID) {
			row.SourceID = ""
		}
		if !demoID.MatchString(row.Serial) {
			row.Serial = ""
		} else {
			counts[row.Serial]++
		}
	}
	serials := make([]string, 0, len(counts))
	for serial := range counts {
		serials = append(serials, serial)
	}
	duplicates, err := queries.ExistingImportSerials(ctx, store.ExistingImportSerialsParams{ScopeKey: scope, Serials: serials})
	if err != nil {
		return err
	}
	existing := make(map[string]bool, len(duplicates))
	for _, serial := range duplicates {
		existing[serial] = true
	}
	for i := range rows {
		row := &rows[i]
		switch {
		case row.SourceID == "" || row.Serial == "":
			row.Error = "两列都须使用 DEMO- 开头的合成编号"
		case counts[row.Serial] > 1:
			row.Error = "文件内个案序列号重复"
		case existing[row.Serial]:
			row.Error = importedSerialError
		}
	}
	return nil
}

func (s service) previewImportRows(w http.ResponseWriter, req *http.Request, user cases.Identity,
	name, parent string, rows []caseImportRow) {
	ctx := req.Context()
	id := "PILOT-IMPORT-" + newUUID().String()
	err := pgx.BeginFunc(ctx, s.db, func(tx pgx.Tx) error {
		queries := store.New(tx)
		if err := validateImportRows(ctx, queries, user.Department, rows); err != nil {
			return err
		}
		if err := queries.CreateImportJob(ctx, store.CreateImportJobParams{ID: id, ScopeKey: user.Department,
			Actor: user.Name, Filename: name, ParentID: parent, Total: int32(len(rows))}); err != nil {
			return err
		}
		for _, row := range rows {
			if err := queries.AddImportRow(ctx, store.AddImportRowParams{JobID: id, Line: row.Line,
				SourceID: row.SourceID, Serial: row.Serial, ErrorText: row.Error}); err != nil {
				return err
			}
		}
		return nil
	})
	if err != nil {
		unavailable(w, "preview case import")
		return
	}
	s.replyImportJob(w, req, user, id, http.StatusCreated)
}

func (s service) commitImportJob(w http.ResponseWriter, req *http.Request, user cases.Identity) {
	id, ctx := chi.URLParam(req, "jobID"), req.Context()
	var outcome string
	err := pgx.BeginFunc(ctx, s.db, func(tx pgx.Tx) error {
		if err := requireCasePermission(ctx, tx, user.Department, caseImportPermission, true); err != nil {
			return err
		}
		queries := store.New(tx)
		job, err := queries.LockImportJob(ctx, store.LockImportJobParams{ScopeKey: user.Department, ID: id, Actor: user.Name})
		if err != nil || job.FinishedAt.Valid {
			return err
		}
		rows, err := queries.ReadImportRows(ctx, id)
		if err != nil {
			return err
		}
		if job.ParentID != "" {
			for _, row := range rows {
				claimed, err := queries.MarkImportRowRetried(ctx, store.MarkImportRowRetriedParams{
					JobID: job.ParentID, Line: row.Line, RetryJobID: pgtype.Text{String: id, Valid: true},
				})
				if err != nil {
					return err
				}
				if claimed != 1 {
					return errRetryClaimed
				}
			}
		}
		batch, count, err := applyImportRows(ctx, queries, user.Department, id, rows)
		if err != nil {
			return err
		}
		if err := queries.FinishImportJob(ctx, store.FinishImportJobParams{ID: id, BatchID: batch, Succeeded: count}); err != nil {
			return err
		}
		switch {
		case count == 0:
			outcome = "failed"
		case count < int32(len(rows)):
			outcome = "partial"
		default:
			outcome = "completed"
		}
		return audit(ctx, tx, user, "case_import", id)
	})
	switch {
	case errors.Is(err, errCasePermission):
		failure(w, http.StatusForbidden, "当前账号没有本部门的案件导入权限")
	case errors.Is(err, pgx.ErrNoRows):
		failure(w, http.StatusNotFound, "未找到导入任务")
	case errors.Is(err, errRetryClaimed):
		failure(w, http.StatusConflict, "部分失败行已由其他重试任务提交，请刷新导入记录")
	case err != nil:
		telemetry.Import(ctx, "case", "error")
		unavailable(w, "commit import job")
	default:
		if outcome != "" {
			telemetry.Import(ctx, "case", outcome)
		}
		s.replyImportJob(w, req, user, id, http.StatusOK)
	}
}

func applyImportRows(ctx context.Context, queries *store.Queries, scope, id string,
	rows []store.ReadImportRowsRow) (string, int32, error) {
	// Acquire unique-index entries in the same order across concurrent imports.
	slices.SortFunc(rows, func(a, b store.ReadImportRowsRow) int { return strings.Compare(a.Serial, b.Serial) })
	var batch string
	var count int32
	for _, row := range rows {
		if row.Error != "" {
			continue
		}
		if batch == "" {
			batch = "PILOT-BATCH-" + newUUID().String()
			if err := queries.StartCaseImportBatch(ctx, batch); err != nil {
				return "", 0, err
			}
		}
		inserted, err := queries.ImportNewCase(ctx, store.ImportNewCaseParams{
			ID: newUUID().String(), BatchID: batch, SourceID: row.SourceID, Serial: row.Serial, ScopeKey: scope,
		})
		if err != nil {
			return "", 0, err
		}
		if inserted == 0 {
			err := queries.MarkImportRowError(ctx, store.MarkImportRowErrorParams{
				JobID: id, Line: row.Line, ErrorText: importedSerialError,
			})
			if err != nil {
				return "", 0, err
			}
		}
		count += int32(inserted)
	}
	if count == 0 && batch != "" {
		return "", 0, queries.RemoveEmptyImportBatch(ctx, batch)
	}
	return batch, count, nil
}

func (s service) retryImportRows(w http.ResponseWriter, req *http.Request, user cases.Identity) {
	var body struct {
		Rows []struct {
			Line     int32  `json:"line"`
			SourceID string `json:"sourceId"`
			Serial   string `json:"serial"`
		} `json:"rows"`
	}
	if !readJSONLimit(w, req, &body, 32<<10) {
		return
	}
	if len(body.Rows) == 0 || len(body.Rows) > importMaxRows {
		failure(w, http.StatusBadRequest, "请选择 1 至 100 条失败行")
		return
	}
	ctx := req.Context()
	queries := store.New(s.db)
	id := chi.URLParam(req, "jobID")
	job, err := queries.ReadImportJob(ctx, store.ReadImportJobParams{ID: id, ScopeKey: user.Department, Actor: user.Name})
	if errors.Is(err, pgx.ErrNoRows) || (err == nil && !job.FinishedAt.Valid) {
		failure(w, http.StatusNotFound, "未找到已完成的导入记录")
		return
	}
	if err != nil {
		unavailable(w, "read import retry parent")
		return
	}
	original, err := queries.ReadImportRows(ctx, id)
	if err != nil {
		unavailable(w, "read failed import rows")
		return
	}
	available := make(map[int32]bool)
	for _, row := range original {
		if row.Error != "" && row.RetryJobID == "" {
			available[row.Line] = true
		}
	}
	rows := make([]caseImportRow, 0, len(body.Rows))
	for _, row := range body.Rows {
		if !available[row.Line] {
			failure(w, http.StatusConflict, "仅可重试尚未重试的失败行，每行只能选择一次")
			return
		}
		delete(available, row.Line)
		rows = append(rows, caseImportRow{Line: row.Line, SourceID: row.SourceID, Serial: row.Serial})
	}
	s.previewImportRows(w, req, user, job.Filename, id, rows)
}
