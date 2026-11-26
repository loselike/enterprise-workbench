package pilot

import (
	"context"
	"errors"
	"net/http"
	"strings"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"

	"workbench.local/workbench/internal/authorization"
	"workbench.local/workbench/internal/cases"
	"workbench.local/workbench/internal/performance/store"
)

const settlementPageSize = 12

type settlementError struct {
	status  int
	message string
}

func (err settlementError) Error() string { return err.message }

func settlementFailure(w http.ResponseWriter, err error, action string) {
	var rejected settlementError
	switch {
	case errors.As(err, &rejected):
		failure(w, rejected.status, rejected.message)
	case errors.Is(err, pgx.ErrNoRows):
		failure(w, http.StatusNotFound, "未找到结算批次或业务员")
	default:
		unavailable(w, action)
	}
}

func settlementMonth(raw string) (pgtype.Date, error) {
	value, err := time.Parse("2006-01", raw)
	if err != nil || value.Year() < 1900 || value.Format("2006-01") != raw {
		return pgtype.Date{}, settlementError{http.StatusBadRequest, "请选择有效的佣金月"}
	}
	return pgtype.Date{Time: value, Valid: true}, nil
}

func requireSettlementAccess(ctx context.Context, q *store.Queries, user cases.Identity) error {
	role, err := q.CanManageSettlements(ctx, store.CanManageSettlementsParams{Department: user.Department, Actor: user.Name})
	if err != nil {
		return err
	}
	facts := accountPolicy(accountAccess(ctx))
	facts.SettlementAdmin = role
	if !facts.Allows(authorization.ManageSettlements) {
		return settlementError{http.StatusForbidden, "此工作区仅向本部门的佣金结算管理员开放"}
	}
	return nil
}

type settlementBatchView struct {
	ID        string     `json:"id"`
	Revision  int32      `json:"revision"`
	CreatedAt time.Time  `json:"createdAt"`
	CreatedBy string     `json:"createdBy"`
	LockedAt  *time.Time `json:"lockedAt,omitempty"`
	LockedBy  string     `json:"lockedBy,omitempty"`
}

type settlementAmounts struct {
	PrincipalCents  int64 `json:"principalCents"`
	RecoveredCents  int64 `json:"recoveredCents"`
	CommissionCents int64 `json:"commissionCents"`
	AdjustmentCents int64 `json:"adjustmentCents"`
	FinalCents      int64 `json:"finalCents"`
}

type settlementLineView struct {
	Agent       string `json:"agent"`
	RecoveryBps int32  `json:"recoveryBps"`
	settlementAmounts
}

type settlementSummary struct {
	LineCount int64 `json:"lineCount"`
	settlementAmounts
}

type settlementResponse struct {
	SourceCount int64                `json:"sourceCount"`
	Batch       *settlementBatchView `json:"batch,omitempty"`
	Totals      *settlementSummary   `json:"totals,omitempty"`
	Items       []settlementLineView `json:"items"`
	HasNext     bool                 `json:"hasNext"`
}

func (s service) settlementWorkspace(w http.ResponseWriter, req *http.Request, user cases.Identity) {
	query := req.URL.Query()
	month, err := settlementMonth(query.Get("month"))
	if err != nil {
		settlementFailure(w, err, "read settlement")
		return
	}
	offset, ok := assignmentPage(w, req, settlementPageSize)
	if !ok {
		return
	}
	keyword := strings.TrimSpace(query.Get("q"))
	if len(keyword) > 160 {
		failure(w, http.StatusBadRequest, "请缩短业务员搜索条件")
		return
	}

	ctx := req.Context()
	result := settlementResponse{Items: []settlementLineView{}}
	err = pgx.BeginTxFunc(ctx, s.db, pgx.TxOptions{IsoLevel: pgx.RepeatableRead, AccessMode: pgx.ReadOnly}, func(tx pgx.Tx) error {
		q := store.New(tx)
		if err := requireSettlementAccess(ctx, q, user); err != nil {
			return err
		}
		batch, err := q.SettlementForMonth(ctx, store.SettlementForMonthParams{Department: user.Department, DataMonth: month})
		if errors.Is(err, pgx.ErrNoRows) {
			result.SourceCount, err = q.SettlementSourceCount(ctx, store.SettlementSourceCountParams{Department: user.Department, DataMonth: month})
			return err
		}
		if err != nil {
			return err
		}
		result.Batch = &settlementBatchView{ID: batch.ID, Revision: batch.Revision, CreatedAt: batch.CreatedAt.Time, CreatedBy: batch.CreatedBy}
		if batch.LockedAt.Valid {
			result.Batch.LockedAt = &batch.LockedAt.Time
			result.Batch.LockedBy = batch.LockedBy.String
		}
		totals, err := q.SettlementTotals(ctx, batch.ID)
		if err != nil {
			return err
		}
		result.Totals = &settlementSummary{LineCount: totals.LineCount, settlementAmounts: settlementAmounts{
			PrincipalCents: totals.PrincipalCents, RecoveredCents: totals.RecoveredCents, CommissionCents: totals.CommissionCents,
			AdjustmentCents: totals.AdjustmentCents, FinalCents: totals.CommissionCents + totals.AdjustmentCents,
		}}
		rows, err := q.SettlementLines(ctx, store.SettlementLinesParams{SettlementID: batch.ID, Keyword: keyword,
			StartAt: offset, FetchCount: pgtype.Int4{Int32: settlementPageSize + 1, Valid: true}})
		if err != nil {
			return err
		}
		result.HasNext = len(rows) > settlementPageSize
		for _, row := range rows[:min(len(rows), settlementPageSize)] {
			result.Items = append(result.Items, settlementLineView{Agent: row.Agent, RecoveryBps: row.RecoveryBps,
				settlementAmounts: settlementAmounts{PrincipalCents: row.PrincipalCents, RecoveredCents: row.RecoveredCents,
					CommissionCents: row.CommissionCents, AdjustmentCents: row.AdjustmentCents,
					FinalCents: row.CommissionCents + row.AdjustmentCents}})
		}
		return nil
	})
	if err != nil {
		settlementFailure(w, err, "read settlement workspace")
		return
	}
	reply(w, http.StatusOK, result)
}

type settlementAdjustmentView struct {
	ID         int64     `json:"id"`
	DeltaCents int64     `json:"deltaCents"`
	Reason     string    `json:"reason"`
	Actor      string    `json:"actor"`
	CreatedAt  time.Time `json:"createdAt"`
}

func (s service) settlementAdjustmentHistory(w http.ResponseWriter, req *http.Request, user cases.Identity) {
	offset, ok := assignmentPage(w, req, settlementPageSize)
	if !ok {
		return
	}
	id, agent := chi.URLParam(req, "settlementID"), strings.TrimSpace(req.URL.Query().Get("agent"))
	if agent == "" || len(agent) > 160 {
		failure(w, http.StatusBadRequest, "请选择业务员")
		return
	}
	ctx := req.Context()
	q := store.New(s.db)
	if err := requireSettlementAccess(ctx, q, user); err != nil {
		settlementFailure(w, err, "read settlement permission")
		return
	}
	if _, err := q.SettlementByID(ctx, store.SettlementByIDParams{ID: id, Department: user.Department}); err != nil {
		settlementFailure(w, err, "read settlement batch")
		return
	}
	if err := requireSettlementAgent(ctx, q, id, agent); err != nil {
		settlementFailure(w, err, "read settlement agent")
		return
	}
	rows, err := q.SettlementAdjustments(ctx, store.SettlementAdjustmentsParams{SettlementID: id, Agent: agent, StartAt: offset})
	if err != nil {
		settlementFailure(w, err, "read settlement adjustments")
		return
	}
	items := make([]settlementAdjustmentView, 0, min(len(rows), settlementPageSize))
	for _, row := range rows[:min(len(rows), settlementPageSize)] {
		items = append(items, settlementAdjustmentView{ID: row.ID, DeltaCents: row.DeltaCents,
			Reason: row.Reason, Actor: row.Actor, CreatedAt: row.CreatedAt.Time})
	}
	reply(w, http.StatusOK, map[string]any{"items": items, "hasNext": len(rows) > settlementPageSize})
}

func requireSettlementAgent(ctx context.Context, q *store.Queries, id, agent string) error {
	allowed, err := q.SettlementLineExists(ctx, store.SettlementLineExistsParams{SettlementID: id, Agent: agent})
	if err != nil {
		return err
	}
	if !allowed {
		return pgx.ErrNoRows
	}
	return nil
}
