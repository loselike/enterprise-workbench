package pilot

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"

	"workbench.local/workbench/internal/cases"
	"workbench.local/workbench/internal/performance/store"
)

const cpmsPageSize = 12

type cpmsImportFileView struct {
	ID         string    `json:"id"`
	Filename   string    `json:"filename"`
	ImportedAt time.Time `json:"importedAt"`
	Total      int32     `json:"total"`
	Success    int32     `json:"success"`
	Withdrawn  bool      `json:"withdrawn"`
}

type cpmsImportBatchView struct {
	Number    string `json:"number"`
	Total     int32  `json:"total"`
	Success   int32  `json:"success"`
	Withdrawn bool   `json:"withdrawn"`
}

type cpmsImportDetailView struct {
	File        cpmsImportFileView    `json:"file"`
	Headers     []string              `json:"headers"`
	Lines       []cpmsImportLine      `json:"lines"`
	Batches     []cpmsImportBatchView `json:"batches"`
	HasNext     bool                  `json:"hasNext"`
	MoreBatches bool                  `json:"moreBatches"`
}

func cpmsFailure(w http.ResponseWriter, err error) {
	if errors.Is(err, pgx.ErrNoRows) {
		failure(w, http.StatusNotFound, "该部门没有这条导入记录")
		return
	}
	settlementFailure(w, err, "process CPMS import")
}

func requireCPMSImportAccess(ctx context.Context, db policyReader, user cases.Identity, lock bool, permissions ...string) error {
	allowed, err := performanceBusinessAccess(ctx, db, user, lock, permissions...)
	if err == nil && !allowed {
		return settlementError{http.StatusForbidden, "当前账号没有该部门的 CPMS 操作权限"}
	}
	return err
}

func (s service) cpmsAccess(handler action) action {
	return func(w http.ResponseWriter, req *http.Request, user cases.Identity) {
		if len(cpmsFields[chi.URLParam(req, "kind")]) == 0 {
			failure(w, http.StatusNotFound, "请选择委案或还款导入")
			return
		}
		if err := requireCPMSImportAccess(req.Context(), s.db, user, false, cpmsImportPermission, cpmsWithdrawPermission); err != nil {
			cpmsFailure(w, err)
			return
		}
		w.Header().Set("Cache-Control", "no-store")
		handler(w, req, user)
	}
}

func (s service) cpmsImportHistory(w http.ResponseWriter, req *http.Request, user cases.Identity) {
	offset, ok := assignmentPage(w, req, cpmsPageSize)
	if !ok {
		return
	}
	items, err := store.New(s.db).CPMSImportList(req.Context(), store.CPMSImportListParams{
		Department: user.Department, Kind: chi.URLParam(req, "kind"), PageOffset: offset, PageLimit: cpmsPageSize + 1,
	})
	if err != nil {
		cpmsFailure(w, err)
		return
	}
	files := make([]cpmsImportFileView, 0, min(len(items), cpmsPageSize))
	for _, item := range items[:min(len(items), cpmsPageSize)] {
		files = append(files, cpmsImportFileView{item.ID, item.Filename, item.ImportedAt.Time, item.TotalCount, item.SuccessCount, item.WithdrawnAt.Valid})
	}
	canImport, importErr := performanceBusinessAccess(req.Context(), s.db, user, false, cpmsImportPermission)
	canWithdraw, withdrawErr := performanceBusinessAccess(req.Context(), s.db, user, false, cpmsWithdrawPermission)
	if importErr != nil || withdrawErr != nil {
		unavailable(w, "read CPMS import permissions")
		return
	}
	reply(w, http.StatusOK, map[string]any{"items": files, "hasNext": len(items) > cpmsPageSize, "canImport": canImport, "canWithdraw": canWithdraw})
}

func cpmsFileID(w http.ResponseWriter, req *http.Request) (pgtype.UUID, bool) {
	var id pgtype.UUID
	if err := id.Scan(chi.URLParam(req, "fileID")); err != nil || !id.Valid {
		failure(w, http.StatusNotFound, "该部门没有这条导入记录")
		return id, false
	}
	return id, true
}

func (s service) cpmsImportDetail(w http.ResponseWriter, req *http.Request, user cases.Identity) {
	id, ok := cpmsFileID(w, req)
	if !ok {
		return
	}
	offset, ok := assignmentPage(w, req, cpmsPageSize)
	if !ok {
		return
	}
	batchOffset, ok := pageOffset(w, req.URL.Query().Get("batchPage"), cpmsPageSize)
	if !ok {
		return
	}
	kind := chi.URLParam(req, "kind")
	batch := req.URL.Query().Get("batch")
	if batch != "" && (kind != "assignment" || !validActivationField(batch, 180)) {
		failure(w, http.StatusBadRequest, "请选择有效的委案批次")
		return
	}
	ctx := req.Context()
	detail := cpmsImportDetailView{Headers: cpmsHeaders(kind), Lines: []cpmsImportLine{}, Batches: []cpmsImportBatchView{}}
	err := pgx.BeginTxFunc(ctx, s.db, pgx.TxOptions{IsoLevel: pgx.RepeatableRead, AccessMode: pgx.ReadOnly}, func(tx pgx.Tx) error {
		q := store.New(tx)
		file, err := q.CPMSImportFile(ctx, store.CPMSImportFileParams{Department: user.Department, Kind: kind, FileID: id})
		if err != nil {
			return err
		}
		detail.File = cpmsImportFileView{file.ID, file.Filename, file.ImportedAt.Time, file.TotalCount, file.SuccessCount, file.WithdrawnAt.Valid}
		if kind == "assignment" {
			batches, err := q.CPMSImportBatches(ctx, store.CPMSImportBatchesParams{FileID: id, PageOffset: batchOffset, PageLimit: cpmsPageSize + 1})
			if err != nil {
				return err
			}
			detail.MoreBatches = len(batches) > cpmsPageSize
			for _, item := range batches[:min(len(batches), cpmsPageSize)] {
				detail.Batches = append(detail.Batches, cpmsImportBatchView{item.BatchNumber, item.TotalCount, item.SuccessCount, file.WithdrawnAt.Valid || item.Withdrawn})
			}
		}
		lines, err := q.CPMSImportLines(ctx, store.CPMSImportLinesParams{
			FileID: id, BatchFilter: batch, FailedOnly: req.URL.Query().Get("failed") == "1", PageOffset: offset, PageLimit: cpmsPageSize + 1,
		})
		if err != nil {
			return err
		}
		detail.HasNext = len(lines) > cpmsPageSize
		for _, item := range lines[:min(len(lines), cpmsPageSize)] {
			line := cpmsImportLine{Line: item.LineNumber, Batch: item.BatchNumber, SourceID: item.SourceCaseID,
				Problem: item.Problem, Withdrawn: file.WithdrawnAt.Valid || item.WithdrawnAt.Valid}
			if err := json.Unmarshal(item.Cells, &line.Cells); err != nil {
				return err
			}
			detail.Lines = append(detail.Lines, line)
		}
		return nil
	})
	if err != nil {
		cpmsFailure(w, err)
		return
	}
	reply(w, http.StatusOK, detail)
}

func (s service) previewCPMSImport(w http.ResponseWriter, req *http.Request, user cases.Identity) {
	if err := requireCPMSImportAccess(req.Context(), s.db, user, false, cpmsImportPermission); err != nil {
		cpmsFailure(w, err)
		return
	}
	kind := chi.URLParam(req, "kind")
	_, preview, _, err := readCPMSImport(w, req, user.Department, kind)
	if err != nil {
		failure(w, http.StatusBadRequest, err.Error())
		return
	}
	preview.ExistingID, err = store.New(s.db).ActiveCPMSImport(req.Context(), store.ActiveCPMSImportParams{
		Department: user.Department, Kind: kind, Digest: preview.Digest,
	})
	if err != nil && !errors.Is(err, pgx.ErrNoRows) {
		cpmsFailure(w, err)
		return
	}
	reply(w, http.StatusOK, preview)
}

func (s service) commitCPMSImport(w http.ResponseWriter, req *http.Request, user cases.Identity) {
	kind := chi.URLParam(req, "kind")
	name, preview, lines, err := readCPMSImport(w, req, user.Department, kind)
	if err != nil {
		failure(w, http.StatusBadRequest, err.Error())
		return
	}
	if preview.Digest != req.Header.Get("X-Import-Preview") {
		failure(w, http.StatusConflict, "请重新预览当前部门和类型下的文件")
		return
	}
	ctx := req.Context()
	var id string
	duplicate := false
	err = pgx.BeginFunc(ctx, s.db, func(tx pgx.Tx) error {
		q := store.New(tx)
		if err := requireCPMSImportAccess(ctx, tx, user, true, cpmsImportPermission); err != nil {
			return err
		}
		file, err := q.CreateCPMSImport(ctx, store.CreateCPMSImportParams{
			Department: user.Department, Kind: kind, Filename: name, Digest: preview.Digest,
			TotalCount: int32(preview.Total), SuccessCount: int32(preview.Success), ImportedBy: accountAccess(ctx).Code,
		})
		if errors.Is(err, pgx.ErrNoRows) {
			id, err = q.ActiveCPMSImport(ctx, store.ActiveCPMSImportParams{Department: user.Department, Kind: kind, Digest: preview.Digest})
			duplicate = true
			return err
		}
		if err != nil {
			return err
		}
		items := make([]store.InsertCPMSImportLineParams, 0, len(lines))
		for _, line := range lines {
			cells, err := json.Marshal(line.Cells)
			if err != nil {
				return err
			}
			items = append(items, store.InsertCPMSImportLineParams{
				FileID: file, LineNumber: line.Line, BatchNumber: line.Batch, SourceCaseID: line.SourceID, Cells: cells, Problem: line.Problem,
			})
		}
		if _, err := q.InsertCPMSImportLine(ctx, items); err != nil {
			return err
		}
		id = file.String()
		return audit(ctx, tx, user, "performance_cpms_import", id)
	})
	if err != nil {
		cpmsFailure(w, err)
		return
	}
	status := http.StatusCreated
	if duplicate {
		status = http.StatusOK
	}
	reply(w, status, map[string]any{"id": id, "total": preview.Total, "success": preview.Success, "duplicate": duplicate})
}

func (s service) withdrawCPMSImport(w http.ResponseWriter, req *http.Request, user cases.Identity) {
	id, ok := cpmsFileID(w, req)
	if !ok {
		return
	}
	var request struct {
		Batch string `json:"batch"`
	}
	if !readJSONLimit(w, req, &request, 4<<10) {
		return
	}
	kind := chi.URLParam(req, "kind")
	if request.Batch != "" && (kind != "assignment" || !validActivationField(request.Batch, 180)) {
		failure(w, http.StatusBadRequest, "请选择有效的委案批次")
		return
	}
	ctx := req.Context()
	err := pgx.BeginFunc(ctx, s.db, func(tx pgx.Tx) error {
		q := store.New(tx)
		if err := requireCPMSImportAccess(ctx, tx, user, true, cpmsWithdrawPermission); err != nil {
			return err
		}
		state, err := q.LockCPMSImport(ctx, store.LockCPMSImportParams{Department: user.Department, Kind: kind, FileID: id})
		if err != nil || state.Valid {
			return err
		}
		if request.Batch == "" {
			if err := q.WithdrawCPMSImport(ctx, id); err != nil {
				return err
			}
			return audit(ctx, tx, user, "performance_cpms_withdraw_file", id.String())
		}
		count, err := q.WithdrawCPMSImportBatch(ctx, store.WithdrawCPMSImportBatchParams{FileID: id, BatchNumber: request.Batch})
		if err != nil {
			return err
		}
		if count == 0 {
			return settlementError{http.StatusConflict, "该委案批次不存在或已撤回"}
		}
		return audit(ctx, tx, user, "performance_cpms_withdraw_batch", id.String()+"/"+request.Batch)
	})
	if err != nil {
		cpmsFailure(w, err)
		return
	}
	reply(w, http.StatusOK, map[string]bool{"withdrawn": true})
}
