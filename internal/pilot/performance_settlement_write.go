package pilot

import (
	"context"
	"net/http"
	"strconv"
	"strings"
	"unicode"
	"unicode/utf8"

	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5"

	"workbench.local/workbench/internal/cases"
	"workbench.local/workbench/internal/performance/store"
)

type settlementChange struct {
	ID       string `json:"id"`
	Revision int32  `json:"revision"`
}

func (s service) writeSettlement(w http.ResponseWriter, req *http.Request, user cases.Identity, action string, status int,
	command func(context.Context, *store.Queries) (settlementChange, string, error)) {
	ctx := req.Context()
	var change settlementChange
	err := pgx.BeginFunc(ctx, s.db, func(tx pgx.Tx) error {
		q := store.New(tx)
		if err := requireSettlementAccess(ctx, q, user, true); err != nil {
			return err
		}
		var err error
		var target string
		change, target, err = command(ctx, q)
		if err != nil {
			return err
		}
		return audit(ctx, tx, user, action, target)
	})
	if err != nil {
		settlementFailure(w, err, action)
		return
	}
	reply(w, status, change)
}

func (s service) createSettlement(w http.ResponseWriter, req *http.Request, user cases.Identity) {
	var body struct {
		Month string `json:"month"`
	}
	if !readJSON(w, req, &body) {
		return
	}
	month, err := settlementMonth(body.Month)
	if err != nil {
		settlementFailure(w, err, "open settlement")
		return
	}
	s.writeSettlement(w, req, user, "performance_settlement_created", http.StatusCreated,
		func(ctx context.Context, q *store.Queries) (settlementChange, string, error) {
			if err := q.LockPerformanceMonth(ctx, store.LockPerformanceMonthParams{Department: user.Department, DataMonth: month}); err != nil {
				return settlementChange{}, "", err
			}
			id := newUUID().String()
			inserted, err := q.OpenSettlement(ctx, store.OpenSettlementParams{ID: id, Department: user.Department, DataMonth: month, Actor: user.Name})
			if err != nil {
				return settlementChange{}, "", err
			}
			if inserted == 0 {
				return settlementChange{}, "", settlementError{http.StatusConflict, "该佣金月已有结算批次，请刷新查看"}
			}
			rows, err := q.SnapshotSettlementLines(ctx, store.SnapshotSettlementLinesParams{SettlementID: id, Department: user.Department, DataMonth: month})
			if err != nil {
				return settlementChange{}, "", err
			}
			if rows == 0 {
				return settlementChange{}, "", settlementError{http.StatusConflict, "该佣金月暂无可结算的业绩快照"}
			}
			return settlementChange{ID: id, Revision: 1}, id, nil
		})
}

func lockEditableSettlement(ctx context.Context, q *store.Queries, id, department string, revision int32) error {
	batch, err := q.LockSettlement(ctx, store.LockSettlementParams{ID: id, Department: department})
	if err != nil {
		return err
	}
	if batch.LockedAt.Valid {
		return settlementError{http.StatusConflict, "该批次已锁定"}
	}
	if batch.Revision != revision {
		return settlementError{http.StatusConflict, "批次已有更新，请刷新后重新核对"}
	}
	return nil
}

func (s service) addSettlementAdjustment(w http.ResponseWriter, req *http.Request, user cases.Identity) {
	var body struct {
		Agent      string `json:"agent"`
		DeltaCents int64  `json:"deltaCents"`
		Reason     string `json:"reason"`
		Revision   int32  `json:"revision"`
	}
	if !readJSON(w, req, &body) {
		return
	}
	body.Agent, body.Reason = strings.TrimSpace(body.Agent), strings.TrimSpace(body.Reason)
	const maxAdjustmentCents = 999_999_999_999
	if body.Agent == "" || len(body.Agent) > 160 || body.DeltaCents == 0 ||
		body.DeltaCents < -maxAdjustmentCents || body.DeltaCents > maxAdjustmentCents || body.Revision < 1 {
		failure(w, http.StatusBadRequest, "请选择业务员并填写有效的非零调整金额")
		return
	}
	if body.Reason == "" || utf8.RuneCountInString(body.Reason) > 240 || strings.ContainsFunc(body.Reason, unicode.IsControl) {
		failure(w, http.StatusBadRequest, "请填写 1 至 240 字的调整原因")
		return
	}

	id := chi.URLParam(req, "settlementID")
	s.writeSettlement(w, req, user, "performance_settlement_adjusted", http.StatusCreated,
		func(ctx context.Context, q *store.Queries) (settlementChange, string, error) {
			if err := lockEditableSettlement(ctx, q, id, user.Department, body.Revision); err != nil {
				return settlementChange{}, "", err
			}
			if err := requireSettlementAgent(ctx, q, id, body.Agent); err != nil {
				return settlementChange{}, "", err
			}
			adjustment, err := q.AddSettlementAdjustment(ctx, store.AddSettlementAdjustmentParams{
				SettlementID: id, Agent: body.Agent, DeltaCents: body.DeltaCents, Reason: body.Reason, Actor: user.Name,
			})
			if err != nil {
				return settlementChange{}, "", err
			}
			return settlementChange{ID: id, Revision: body.Revision + 1}, id + "/" + strconv.FormatInt(adjustment, 10), q.ReviseSettlement(ctx, id)
		})
}

func (s service) lockSettlement(w http.ResponseWriter, req *http.Request, user cases.Identity) {
	var body struct {
		Revision int32 `json:"revision"`
	}
	if !readJSON(w, req, &body) {
		return
	}
	if body.Revision < 1 {
		failure(w, http.StatusBadRequest, "请先读取待核对批次")
		return
	}
	id := chi.URLParam(req, "settlementID")
	s.writeSettlement(w, req, user, "performance_settlement_locked", http.StatusOK,
		func(ctx context.Context, q *store.Queries) (settlementChange, string, error) {
			if err := lockEditableSettlement(ctx, q, id, user.Department, body.Revision); err != nil {
				return settlementChange{}, "", err
			}
			return settlementChange{ID: id, Revision: body.Revision + 1}, id, q.FinalizeSettlement(ctx, store.FinalizeSettlementParams{ID: id, Actor: user.Name})
		})
}
