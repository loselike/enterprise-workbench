package pilot

import (
	"net/http"
	"strconv"
	"time"

	"github.com/jackc/pgx/v5"

	"workbench.local/workbench/internal/cases"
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
	if order != "recovery" && order != "weight" {
		failure(w, http.StatusBadRequest, "请选择回收率或权重排序")
		return
	}
	ctx := req.Context()
	const pageSize = 10
	items, err := s.db.Query(ctx, `
	    SELECT agent, principal_cents, recovered_cents, recovery_bps, weight_score, commission_cents
	    FROM pilot_performance_row WHERE department = $1 AND data_month = $2::date
	    ORDER BY CASE WHEN $3 = 'weight' THEN weight_score ELSE recovery_bps END DESC, agent
	    LIMIT $4 OFFSET $5`, user.Department, month.Format("2006-01-02"), order, pageSize+1, (pageNumber-1)*pageSize)
	if err != nil {
		unavailable(w, "list performance")
		return
	}
	performance, err := pgx.CollectRows(items, pgx.RowToStructByPos[performanceRow])
	if err != nil {
		unavailable(w, "decode performance")
		return
	}
	hasNext := len(performance) > pageSize
	if hasNext {
		performance = performance[:pageSize]
	}
	var currentPage performanceRow
	for _, row := range performance {
		currentPage.PrincipalCents += row.PrincipalCents
		currentPage.RecoveredCents += row.RecoveredCents
		currentPage.CommissionCents += row.CommissionCents
	}
	imports, err := s.db.Query(ctx, `
	    SELECT id, kind, filename, status, total_count, success_count FROM pilot_performance_import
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
	})
}
