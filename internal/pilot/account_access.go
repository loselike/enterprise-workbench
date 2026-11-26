package pilot

import (
	"context"
	"errors"
	"log"
	"net/http"
	"sync/atomic"
	"time"

	"github.com/jackc/pgx/v5"

	"workbench.local/workbench/internal/admin/store"
	"workbench.local/workbench/internal/cases"
)

type accountAccessKey struct{}

func accountAccess(ctx context.Context) store.AccountAccessRow {
	account, _ := ctx.Value(accountAccessKey{}).(store.AccountAccessRow)
	return account
}

func loadAccount(ctx context.Context, q *store.Queries, user cases.Identity) (store.AccountAccessRow, error) {
	return q.AccountAccess(ctx, store.AccountAccessParams{Department: user.Department, Actor: user.Name})
}

func rejectSignIn(w http.ResponseWriter) {
	w.Header().Set("WWW-Authenticate", "Bearer")
	failure(w, http.StatusUnauthorized, "请使用有效的试运行访问码")
}

func (s service) authorized(access cases.DemoAccess, handler action) http.HandlerFunc {
	return func(w http.ResponseWriter, req *http.Request) {
		user, ok := access.Authenticate(req.Header.Get("Authorization"))
		if !ok {
			rejectSignIn(w)
			return
		}
		account, err := loadAccount(req.Context(), store.New(s.db), user)
		switch {
		case errors.Is(err, pgx.ErrNoRows):
			rejectSignIn(w)
		case err != nil:
			unavailable(w, "check demo account status")
		case !account.AccountEnabled:
			rejectSignIn(w)
		default:
			req = withAuditIP(req)
			handler(w, req.WithContext(context.WithValue(req.Context(), accountAccessKey{}, account)), user)
		}
	}
}

func (s service) signIn(access cases.DemoAccess) http.HandlerFunc {
	// Anonymous failures share one timestamp-only event per UTC minute.
	var unknownMinute atomic.Int64
	return func(w http.ResponseWriter, req *http.Request) {
		ctx := withAuditIP(req).Context()
		user, known := access.Authenticate(req.Header.Get("Authorization"))
		q := store.New(s.db)
		var account store.AccountAccessRow
		if known {
			var err error
			account, err = loadAccount(ctx, q, user)
			if err != nil && !errors.Is(err, pgx.ErrNoRows) {
				unavailable(w, "load sign-in account")
				return
			}
			known = err == nil
		}
		if !known {
			now := time.Now().Unix() / 60
			if unknownMinute.Swap(now) != now {
				if err := q.RecordUnknownLogin(ctx); err != nil {
					log.Print("pilot could not record anonymous login event")
				}
			}
			rejectSignIn(w)
			return
		}

		outcome := "success"
		if !account.AccountEnabled {
			outcome = "disabled"
		}
		if err := q.RecordLogin(ctx, store.RecordLoginParams{Department: user.Department, Actor: user.Name,
			Outcome: outcome, ClientIp: sourceIP(ctx)}); err != nil {
			unavailable(w, "record sign-in event")
			return
		}
		if !account.AccountEnabled {
			rejectSignIn(w)
			return
		}
		reply(w, http.StatusOK, struct {
			cases.Identity
			SystemAdmin bool `json:"systemAdmin"`
			AuditReader bool `json:"auditReader"`
		}{user, account.SystemAdmin, account.AuditReader})
	}
}
