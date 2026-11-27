package pilot

import (
	"math/big"
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"

	"workbench.local/workbench/internal/cases"
	"workbench.local/workbench/internal/performance/store"
)

type importHistory struct {
	ID           string `json:"id"`
	Kind         string `json:"kind"`
	Filename     string `json:"filename"`
	Status       string `json:"status"`
	TotalCount   int    `json:"totalCount"`
	SuccessCount int    `json:"successCount"`
}

type performanceRow struct {
	Agent           string `json:"agent"`
	PrincipalCents  int64  `json:"principalCents"`
	RecoveredCents  int64  `json:"recoveredCents"`
	RecoveryBps     int    `json:"recoveryBps"`
	WeightScore     int    `json:"weightScore"`
	CommissionCents int64  `json:"commissionCents"`
}

func pageRecoveryRate(recoveredCents, principalCents int64) *string {
	if principalCents == 0 {
		return nil
	}
	ratio := big.NewRat(recoveredCents, principalCents)
	ratio.Mul(ratio, big.NewRat(100, 1))
	rate := ratio.FloatString(2) + "%"
	return &rate
}

func (s service) performance(w http.ResponseWriter, req *http.Request, user cases.Identity) {
	filter := req.URL.Query()
	month, err := time.Parse("2006-01", filter.Get("month"))
	if err != nil {
		failure(w, http.StatusBadRequest, "请选择有效的数据月")
		return
	}
	pageNumber := 1
	if page := filter.Get("page"); page != "" {
		pageNumber, err = strconv.Atoi(page)
		if err != nil || pageNumber < 1 || pageNumber > 10000 {
			failure(w, http.StatusBadRequest, "页码无效")
			return
		}
	}
	order := filter.Get("sort")
	if !performanceSort(order) {
		failure(w, http.StatusBadRequest, "请选择回收率或权重排序")
		return
	}
	employee := strings.TrimSpace(filter.Get("agent"))
	if len(employee) > 160 {
		failure(w, http.StatusBadRequest, "无效的业务员编号")
		return
	}
	ctx := req.Context()
	const pageSize = 10
	items, err := store.New(s.db).ListPerformanceRows(ctx, store.ListPerformanceRowsParams{
		Department: user.Department, DataMonth: pgtype.Date{Time: month, Valid: true},
		Employee: employee, SortKey: order, StartAt: int32((pageNumber - 1) * pageSize),
	})
	if err != nil {
		unavailable(w, "list performance")
		return
	}
	hasNext := len(items) > pageSize
	performance := make([]performanceRow, 0, min(len(items), pageSize))
	for _, row := range items[:min(len(items), pageSize)] {
		performance = append(performance, performanceRow{Agent: row.Agent, PrincipalCents: row.PrincipalCents,
			RecoveredCents: row.RecoveredCents, RecoveryBps: int(row.RecoveryBps), WeightScore: int(row.WeightScore),
			CommissionCents: row.CommissionCents})
	}
	var currentPage performanceRow
	for _, row := range performance {
		currentPage.PrincipalCents += row.PrincipalCents
		currentPage.RecoveredCents += row.RecoveredCents
		currentPage.WeightScore += row.WeightScore
		currentPage.CommissionCents += row.CommissionCents
	}
	imports, err := s.db.Query(ctx, `
	    SELECT id, kind, filename, status, total_count, success_count FROM pilot_performance_import
	    WHERE department = $1 AND data_month = $2::date
	    UNION ALL
	    SELECT id::text, '月度汇总', filename, '已完成', row_count, row_count FROM workbench_performance_snapshot
	    WHERE department = $1 AND data_month = $2::date ORDER BY id LIMIT 100`, user.Department, month.Format("2006-01-02"))
	if err != nil {
		unavailable(w, "list performance imports")
		return
	}
	history, err := pgx.CollectRows(imports, pgx.RowToStructByPos[importHistory])
	if err != nil {
		unavailable(w, "decode performance imports")
		return
	}
	reply(w, http.StatusOK, map[string]any{
		"rows": performance, "imports": history, "totals": currentPage,
		"hasNext": hasNext, "page": pageNumber,
		"currentPageRecoveryRate": pageRecoveryRate(currentPage.RecoveredCents, currentPage.PrincipalCents),
	})
}
