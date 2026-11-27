package pilot

import (
	"bytes"
	"mime"
	"net/http"

	"github.com/jackc/pgx/v5"
	"github.com/xuri/excelize/v2"

	"workbench.local/workbench/internal/cases"
	"workbench.local/workbench/internal/performance/store"
)

func (s service) exportSettlementPayroll(w http.ResponseWriter, req *http.Request, user cases.Identity) {
	// Export is scoped by the commission month, independently of the screen's current search and pagination.
	query := req.URL.Query()
	_, scoped := query["department"]
	if len(query["month"]) != 1 || (len(query) != 1 && !(scoped && len(query) == 2)) {
		failure(w, http.StatusBadRequest, "工资表导出仅接受佣金月")
		return
	}
	monthText := query.Get("month")
	month, err := settlementMonth(monthText)
	if err != nil {
		settlementFailure(w, err, "export settlement payroll")
		return
	}
	ctx := req.Context()
	var content *bytes.Buffer
	err = pgx.BeginFunc(ctx, s.db, func(tx pgx.Tx) error {
		q := store.New(tx)
		if err := requireSettlementAccess(ctx, q, user, true); err != nil {
			return err
		}
		batch, err := q.SettlementForMonth(ctx, store.SettlementForMonthParams{Department: user.Department, DataMonth: month})
		if err != nil {
			return err
		}
		if !batch.LockedAt.Valid {
			return settlementError{http.StatusConflict, "请先核对并锁定该月结算"}
		}
		lines, err := q.SettlementLines(ctx, store.SettlementLinesParams{SettlementID: batch.ID})
		if err != nil {
			return err
		}
		content, err = settlementPayrollWorkbook(monthText, batch.ID, lines)
		if err != nil {
			return err
		}
		return audit(ctx, tx, user, "performance_payroll_exported", batch.ID)
	})
	if err != nil {
		settlementFailure(w, err, "export settlement payroll")
		return
	}

	w.Header().Set("Content-Type", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet")
	w.Header().Set("Content-Disposition", mime.FormatMediaType("attachment", map[string]string{"filename": "试运行佣金工资表-" + monthText + ".xlsx"}))
	_, _ = content.WriteTo(w)
}

func settlementPayrollWorkbook(month, batch string, lines []store.SettlementLinesRow) (*bytes.Buffer, error) {
	book := excelize.NewFile()
	defer book.Close()
	sheet := book.GetSheetName(0)
	if err := book.SetSheetName(sheet, "工资表（试运行）"); err != nil {
		return nil, err
	}
	sheet = "工资表（试运行）"
	header := []any{"佣金月", "业务员编号", "总委托金额", "总回收金额", "回收比例", "佣金快照金额", "调整合计", "试运行结算佣金", "结算批次"}
	if err := book.SetSheetRow(sheet, "A1", &header); err != nil {
		return nil, err
	}
	for i, line := range lines {
		cells := []any{month, line.Agent, float64(line.PrincipalCents) / 100, float64(line.RecoveredCents) / 100,
			float64(line.RecoveryBps) / 10000, float64(line.CommissionCents) / 100, float64(line.AdjustmentCents) / 100,
			float64(line.CommissionCents+line.AdjustmentCents) / 100, batch}
		start, err := excelize.CoordinatesToCellName(1, i+2)
		if err != nil {
			return nil, err
		}
		if err := book.SetSheetRow(sheet, start, &cells); err != nil {
			return nil, err
		}
	}
	moneyFormat, err := book.NewStyle(&excelize.Style{NumFmt: 4})
	if err != nil {
		return nil, err
	}
	ratioFormat, err := book.NewStyle(&excelize.Style{NumFmt: 10})
	if err != nil {
		return nil, err
	}
	for _, column := range []string{"C:D", "F:H"} {
		if err := book.SetColStyle(sheet, column, moneyFormat); err != nil {
			return nil, err
		}
	}
	if err := book.SetColStyle(sheet, "E", ratioFormat); err != nil {
		return nil, err
	}
	if err := book.SetColWidth(sheet, "A", "H", 21); err != nil {
		return nil, err
	}
	if err := book.SetColWidth(sheet, "I", "I", 40); err != nil {
		return nil, err
	}
	return book.WriteToBuffer()
}
