package pilot

import (
	"net/http"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"

	"workbench.local/workbench/internal/cases"
	"workbench.local/workbench/internal/performance/store"
)

const overviewMonthCount = 6

type overviewMonth struct {
	Month           string `json:"month"`
	AgentCount      int64  `json:"agentCount"`
	PrincipalCents  int64  `json:"principalCents"`
	RecoveredCents  int64  `json:"recoveredCents"`
	CommissionCents int64  `json:"commissionCents"`
}

type overviewPosition struct {
	Agent          string `json:"agent"`
	Position       int64  `json:"position"`
	RecoveredCents int64  `json:"recoveredCents"`
	RecoveryBps    int32  `json:"recoveryBps"`
	WeightScore    int32  `json:"weightScore"`
}

type performanceOverviewResult struct {
	Trend   [overviewMonthCount]overviewMonth `json:"trend"`
	Agents  []string                          `json:"agents"`
	Ranking []overviewPosition                `json:"ranking"`
}

func performanceSort(value string) bool {
	return value == "recovery" || value == "weight"
}

func (s service) performanceOverview(w http.ResponseWriter, req *http.Request, user cases.Identity) {
	query := req.URL.Query()
	end, err := time.Parse("2006-01", query.Get("month"))
	if err != nil || end.Year() < 1900 {
		failure(w, http.StatusBadRequest, "请选择有效的数据月")
		return
	}
	sortKey, agent := query.Get("sort"), strings.TrimSpace(query.Get("agent"))
	if !performanceSort(sortKey) || len(agent) > 160 {
		failure(w, http.StatusBadRequest, "请选择有效的业务员和排序方式")
		return
	}

	start := end.AddDate(0, 1-overviewMonthCount, 0)
	filters := store.OverviewMonthsParams{
		Department: user.Department, Agent: agent,
		StartMonth: pgtype.Date{Time: start, Valid: true},
		EndMonth:   pgtype.Date{Time: end, Valid: true},
	}
	ctx := req.Context()
	result := performanceOverviewResult{Agents: []string{}, Ranking: []overviewPosition{}}
	err = pgx.BeginTxFunc(ctx, s.db, pgx.TxOptions{IsoLevel: pgx.RepeatableRead, AccessMode: pgx.ReadOnly}, func(tx pgx.Tx) error {
		queries := store.New(tx)
		months, err := queries.OverviewMonths(ctx, filters)
		if err != nil {
			return err
		}
		result.Trend = formatOverviewTrend(start, months)
		agents, err := queries.OverviewAgents(ctx, store.OverviewAgentsParams{
			Department: user.Department, StartMonth: filters.StartMonth, EndMonth: filters.EndMonth,
		})
		if err != nil {
			return err
		}
		result.Agents = append(result.Agents, agents...)
		positions, err := queries.OverviewRanking(ctx, store.OverviewRankingParams{
			Department: user.Department, EndMonth: filters.EndMonth, Agent: agent, SortKey: sortKey,
		})
		if err != nil {
			return err
		}
		for _, row := range positions {
			result.Ranking = append(result.Ranking, overviewPosition{
				Agent: row.Agent, Position: row.Position, RecoveredCents: row.RecoveredCents,
				RecoveryBps: row.RecoveryBps, WeightScore: row.WeightScore,
			})
		}
		return nil
	})
	if err != nil {
		unavailable(w, "read performance overview")
		return
	}
	reply(w, http.StatusOK, result)
}

func formatOverviewTrend(start time.Time, months []store.OverviewMonthsRow) [overviewMonthCount]overviewMonth {
	var trend [overviewMonthCount]overviewMonth
	snapshots := make(map[string]store.OverviewMonthsRow, len(months))
	for _, row := range months {
		snapshots[row.DataMonth.Time.Format("2006-01")] = row
	}
	for i := range trend {
		month := start.AddDate(0, i, 0).Format("2006-01")
		row := snapshots[month]
		trend[i] = overviewMonth{Month: month, AgentCount: row.Agents,
			PrincipalCents: row.PrincipalCents, RecoveredCents: row.RecoveredCents, CommissionCents: row.CommissionCents}
	}
	return trend
}
