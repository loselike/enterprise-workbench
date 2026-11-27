package pilot

import (
	"context"
	"errors"
	"log"
	"net/http"
	"sync/atomic"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"

	"workbench.local/workbench/internal/admin/store"
	"workbench.local/workbench/internal/authorization"
	"workbench.local/workbench/internal/cases"
)

type accountAccessKey struct{}
type mustChangePasswordKey struct{}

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

func (s service) replyIdentity(w http.ResponseWriter, user cases.Identity, account store.AccountAccessRow, mustChangePassword bool) {
	reply(w, http.StatusOK, struct {
		cases.Identity
		SystemAdmin                    bool `json:"systemAdmin"`
		AuditReader                    bool `json:"auditReader"`
		Formal                         bool `json:"formal"`
		MustChangePassword             bool `json:"mustChangePassword"`
		CanSelectPerformanceDepartment bool `json:"canSelectPerformanceDepartment"`
	}{user, account.SystemAdmin, account.AuditReader, s.formal != nil, mustChangePassword, s.performanceAdministrator(account)})
}

func accountPolicy(account store.AccountAccessRow) authorization.Account {
	return authorization.Account{
		Enabled: account.AccountEnabled, SystemAdmin: account.SystemAdmin, AuditReader: account.AuditReader,
	}
}

func (s service) canManageRTX(account store.AccountAccessRow) bool {
	facts := accountPolicy(account)
	facts.Formal = s.formal != nil
	facts.ConfiguredReviewer = s.rtxReviewerCode != "" && s.rtxReviewerCode == account.Code
	return facts.Allows(authorization.ReviewRTX)
}

func departmentAccess(handler action) action {
	return func(w http.ResponseWriter, req *http.Request, user cases.Identity) {
		facts := accountPolicy(accountAccess(req.Context()))
		facts.Department = user.Department
		if !facts.Allows(authorization.AccessDepartment) {
			failure(w, http.StatusForbidden, "需要有效的部门授权")
			return
		}
		handler(w, req, user)
	}
}

func (s service) authorized(access cases.DemoAccess, handler action, allowPasswordChangeSession bool) http.HandlerFunc {
	return func(w http.ResponseWriter, req *http.Request) {
		ctx := req.Context()
		q := store.New(s.db)
		var user cases.Identity
		var account store.AccountAccessRow
		var err error
		var mustChangePassword bool
		if authorization := req.Header.Get("Authorization"); authorization != "" {
			if s.formal != nil {
				formalRejected(w)
				return
			}
			var ok bool
			user, ok = access.Authenticate(authorization)
			if !ok {
				s.rejectSession(w)
				return
			}
			account, err = loadAccount(ctx, q, user)
		} else {
			digest := browserSessionHash(req, s.formal != nil)
			if digest == nil {
				s.rejectSession(w)
				return
			}
			if req.Method != http.MethodGet && req.Method != http.MethodHead && !s.sessionWriteAllowed(req) {
				failure(w, http.StatusForbidden, "请从工作台发起操作")
				return
			}
			var session store.AccountForSessionRow
			session, err = q.AccountForSession(ctx, store.AccountForSessionParams{TokenHash: digest, Formal: s.formal != nil})
			user = cases.Identity{Department: session.Department, Name: session.Name}
			mustChangePassword = session.MustChangePassword
			account = store.AccountAccessRow{
				Code: session.Code, AccountEnabled: session.AccountEnabled,
				SystemAdmin: session.SystemAdmin, AuditReader: session.AuditReader,
			}
		}
		switch {
		case errors.Is(err, pgx.ErrNoRows):
			s.rejectSession(w)
		case err != nil:
			unavailable(w, "check account status")
		case !account.AccountEnabled:
			s.rejectSession(w)
		case mustChangePassword && !allowPasswordChangeSession:
			failure(w, http.StatusForbidden, "请先修改初始密码")
		default:
			req = withAuditIP(req)
			ctx := context.WithValue(req.Context(), accountAccessKey{}, account)
			ctx = context.WithValue(ctx, formalContextKey{}, s.formal != nil)
			ctx = context.WithValue(ctx, mustChangePasswordKey{}, mustChangePassword)
			handler(w, req.WithContext(ctx), user)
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
		var secret string
		var expires time.Time
		if known {
			err := pgx.BeginFunc(ctx, s.db, func(tx pgx.Tx) error {
				var err error
				account, secret, expires, err = createSession(ctx, req, q.WithTx(tx), user, browserSessionTTL, false)
				return err
			})
			if err != nil && !errors.Is(err, pgx.ErrNoRows) {
				unavailable(w, "create browser session")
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

		if !account.AccountEnabled {
			rejectSignIn(w)
			return
		}
		writeBrowserSession(w, secret, expires, int(browserSessionTTL.Seconds()), false)
		s.replyIdentity(w, user, account, false)
	}
}

func createSession(ctx context.Context, req *http.Request, q *store.Queries, user cases.Identity, ttl time.Duration, formal bool) (store.AccountAccessRow, string, time.Time, error) {
	locked, err := q.LockAccountForSignIn(ctx, store.LockAccountForSignInParams{Department: user.Department, Actor: user.Name})
	account := store.AccountAccessRow(locked)
	if err != nil {
		return account, "", time.Time{}, err
	}
	outcome := "success"
	if !account.AccountEnabled {
		outcome = "disabled"
	}
	if err := q.RecordLogin(ctx, store.RecordLoginParams{Department: user.Department, Actor: user.Name,
		Outcome: outcome, ClientIp: sourceIP(ctx)}); err != nil || !account.AccountEnabled {
		return account, "", time.Time{}, err
	}
	if err := q.DeleteExpiredSessions(ctx); err != nil {
		return account, "", time.Time{}, err
	}
	if previous := browserSessionHash(req, formal); previous != nil {
		if err := q.RevokeBrowserSession(ctx, previous); err != nil {
			return account, "", time.Time{}, err
		}
	}
	secret, digest, err := newBrowserSession()
	if err != nil {
		return account, "", time.Time{}, err
	}
	expires := time.Now().Add(ttl)
	err = q.CreateBrowserSession(ctx, store.CreateBrowserSessionParams{
		TokenHash: digest, AccountCode: account.Code, Formal: formal, ExpiresAt: pgtype.Timestamptz{Time: expires, Valid: true},
	})
	return account, secret, expires, err
}

func (s service) signOut(w http.ResponseWriter, req *http.Request) {
	if digest := browserSessionHash(req, s.formal != nil); digest != nil {
		if !s.sessionWriteAllowed(req) {
			failure(w, http.StatusForbidden, "请从工作台退出登录")
			return
		}
		if err := store.New(s.db).RevokeBrowserSession(req.Context(), digest); err != nil {
			unavailable(w, "revoke browser session")
			return
		}
	}
	writeBrowserSession(w, "", time.Unix(0, 0), -1, s.formal != nil)
	reply(w, http.StatusOK, struct{}{})
}

type formalContextKey struct{}

func formalIdentity(ctx context.Context) bool {
	formal, _ := ctx.Value(formalContextKey{}).(bool)
	return formal
}

func (s service) rejectSession(w http.ResponseWriter) {
	if s.formal != nil {
		failure(w, http.StatusUnauthorized, "请先登录工作台")
		return
	}
	rejectSignIn(w)
}

func (s service) sessionWriteAllowed(req *http.Request) bool {
	if s.formal != nil {
		return s.formal.checkOrigin(req)
	}
	return sameOriginWrite(req)
}
