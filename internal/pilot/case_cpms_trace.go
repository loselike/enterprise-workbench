package pilot

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"slices"
	"strconv"
	"strings"
	"unicode"

	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"

	"workbench.local/workbench/internal/authorization"
	"workbench.local/workbench/internal/cases"
	caseStore "workbench.local/workbench/internal/cases/store"
	performanceStore "workbench.local/workbench/internal/performance/store"
)

const cpmsTracePrefix = "cpms-"
const cpmsRepaymentPageSize = 12

type cpmsTraceField struct {
	Label string `json:"label"`
	Value string `json:"value"`
}

type cpmsTraceRepayment struct {
	ID     string           `json:"id"`
	Date   string           `json:"date"`
	Fields []cpmsTraceField `json:"fields"`
}

type cpmsTraceDetail struct {
	Fields          []cpmsTraceField     `json:"fields"`
	PaymentStatus   string               `json:"paymentStatus"`
	Repayments      []cpmsTraceRepayment `json:"repayments"`
	HasNextPayments bool                 `json:"hasNextPayments"`
}

type cpmsTrace struct {
	cases.Trace
	CPMS cpmsTraceDetail `json:"cpms"`
}

func cpmsTraceID(value string) (pgtype.UUID, int32, bool) {
	var uuid pgtype.UUID
	raw := strings.TrimPrefix(value, cpmsTracePrefix)
	separator := strings.LastIndexByte(raw, '-')
	if separator != 36 || uuid.Scan(raw[:separator]) != nil || !uuid.Valid {
		return uuid, 0, false
	}
	line, err := strconv.ParseInt(raw[separator+1:], 10, 32)
	return uuid, int32(line), err == nil && line >= 2
}

func usableCPMSCaseID(value string) bool {
	return !strings.ContainsAny(value, "*＊•…") &&
		strings.ContainsFunc(strings.Trim(value, "0xX-_. \t"), func(r rune) bool {
			return unicode.IsLetter(r) || unicode.IsDigit(r)
		})
}

func cpmsTraceFields(cells []byte, kind string, included []string) ([]cpmsTraceField, error) {
	var values []string
	if err := json.Unmarshal(cells, &values); err != nil {
		return nil, err
	}
	fields := make([]cpmsTraceField, 0, len(included))
	for i, column := range cpmsFields[kind] {
		if i < len(values) && values[i] != "" && slices.Contains(included, column.name) {
			fields = append(fields, cpmsTraceField{Label: column.name, Value: values[i]})
		}
	}
	return fields, nil
}

func (s service) caseTrace(w http.ResponseWriter, req *http.Request, user cases.Identity) {
	caseID := chi.URLParam(req, "caseID")
	if !strings.HasPrefix(caseID, cpmsTracePrefix) {
		cases.ServeTrace(s.db, w, req, user)
		return
	}
	fileID, lineNumber, valid := cpmsTraceID(caseID)
	if !valid {
		failure(w, http.StatusNotFound, "未找到案件")
		return
	}
	offset, ok := pageOffset(w, req.URL.Query().Get("repaymentPage"), cpmsRepaymentPageSize)
	if !ok {
		return
	}
	w.Header().Set("Cache-Control", "no-store")
	ctx := context.WithValue(req.Context(), performanceAdminKey{}, s.performanceAdministrator(accountAccess(req.Context())))
	result := cpmsTrace{CPMS: cpmsTraceDetail{PaymentStatus: "restricted", Repayments: []cpmsTraceRepayment{}}}
	err := pgx.BeginTxFunc(ctx, s.db, pgx.TxOptions{IsoLevel: pgx.RepeatableRead, AccessMode: pgx.ReadOnly}, func(tx pgx.Tx) error {
		q := caseStore.New(tx)
		origin, err := q.CPMSWorkspaceCase(ctx, caseStore.CPMSWorkspaceCaseParams{
			ScopeKey: user.Department, FileID: fileID, LineNumber: lineNumber,
		})
		if err != nil {
			return err
		}
		result.Trace = cases.Trace{
			Case:        cases.CaseSummary{ID: caseID, SourceSystem: "CPMS", SourceCaseID: origin.SourceCaseID, CaseSerial: origin.CaseNumber},
			Batch:       cases.BatchSummary{ID: fileID.String(), SourceBatchCode: origin.BatchNumber},
			Assignments: []cases.Assignment{},
		}
		canRead, err := performancePermission(ctx, performanceStore.New(tx), user, authorization.ManageSettlements, false)
		if err != nil {
			return err
		}
		columns := []string{"委托方", "业务类型", "手别", "币种", "委托日期", "退单日期", "业务员", "业务员编号", "分案时间"}
		if canRead {
			columns = append(columns, "持卡人", "账号", "卡号", "身份证号", "人民币", "美元", "欧元", "折人民币金额")
		}
		result.CPMS.Fields, err = cpmsTraceFields(origin.Cells, "assignment", columns)
		if err != nil || !canRead {
			return err
		}
		return readCPMSCaseRepayments(ctx, q, user.Department, origin.SourceCaseID, offset, &result.CPMS)
	})
	switch {
	case errors.Is(err, pgx.ErrNoRows):
		failure(w, http.StatusNotFound, "未找到案件")
	case err != nil:
		unavailable(w, "read CPMS case trace")
	default:
		reply(w, http.StatusOK, result)
	}
}

func readCPMSCaseRepayments(ctx context.Context, q *caseStore.Queries, scope, sourceID string, offset int32, detail *cpmsTraceDetail) error {
	detail.PaymentStatus = "no-key"
	if !usableCPMSCaseID(sourceID) {
		return nil
	}
	count, err := q.ActiveCPMSCaseCount(ctx, caseStore.ActiveCPMSCaseCountParams{ScopeKey: scope, SourceCaseID: sourceID})
	if err != nil {
		return err
	}
	detail.PaymentStatus = "ambiguous"
	if count != 1 {
		return nil
	}
	detail.PaymentStatus = "checked"
	rows, err := q.CPMSCaseRepayments(ctx, caseStore.CPMSCaseRepaymentsParams{
		ScopeKey: scope, SourceCaseID: sourceID, PageOffset: offset, PageLimit: cpmsRepaymentPageSize + 1,
	})
	if err != nil {
		return err
	}
	detail.HasNextPayments = len(rows) > cpmsRepaymentPageSize
	for _, row := range rows[:min(cpmsRepaymentPageSize, len(rows))] {
		fields, err := cpmsTraceFields(row.Cells, "repayment", []string{"日期", "币种", "余额", "回款", "扣款", "纯回收", "是否结清", "描述"})
		if err != nil {
			return err
		}
		if len(fields) == 0 || fields[0].Label != "日期" {
			return errors.New("CPMS repayment date required")
		}
		detail.Repayments = append(detail.Repayments, cpmsTraceRepayment{
			ID: row.FileID + "-" + strconv.Itoa(int(row.LineNumber)), Date: fields[0].Value, Fields: fields[1:],
		})
	}
	return nil
}
