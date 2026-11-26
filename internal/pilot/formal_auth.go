package pilot

import (
	"bytes"
	"context"
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"errors"
	"net/http"
	"net/url"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"

	"workbench.local/workbench/internal/admin/store"
	"workbench.local/workbench/internal/cases"
	"workbench.local/workbench/internal/identity"
)

const formalSessionTTL = 12 * time.Hour

type formalAuth struct {
	origin string
	key    []byte
	dummy  identity.Password
	slots  chan struct{}
}

func newFormalAuth(origin string, key []byte) (*formalAuth, error) {
	parsed, err := url.Parse(origin)
	if err != nil || parsed.Scheme != "https" || parsed.Hostname() == "" || parsed.User != nil ||
		parsed.Path != "" || parsed.ForceQuery || parsed.RawQuery != "" || parsed.Fragment != "" || len(key) != 32 || bytes.Equal(key, make([]byte, 32)) {
		return nil, errors.New("正式登录需要 HTTPS 来源和 32 字节密钥")
	}
	value := make([]byte, 32)
	if _, err := rand.Read(value); err != nil {
		return nil, err
	}
	dummy, err := identity.HashPassword("Aa1!" + base64.RawURLEncoding.EncodeToString(value))
	if err != nil {
		return nil, err
	}
	return &formalAuth{origin: origin, key: append([]byte(nil), key...), dummy: dummy, slots: make(chan struct{}, 3)}, nil
}

func (a *formalAuth) checkOrigin(req *http.Request) bool {
	site := req.Header.Get("Sec-Fetch-Site")
	return req.Header.Get("Origin") == a.origin && (site == "" || site == "same-origin")
}

func (a *formalAuth) fingerprint(domain, value string) []byte {
	mac := hmac.New(sha256.New, a.key)
	mac.Write([]byte(domain))
	mac.Write([]byte{0})
	mac.Write([]byte(value))
	return mac.Sum(nil)
}

func (a *formalAuth) rateKey(domain, value string) string {
	return domain + ":" + base64.RawURLEncoding.EncodeToString(a.fingerprint(domain, value))
}

func future(minutes int) pgtype.Timestamptz {
	return pgtype.Timestamptz{Time: time.Now().Add(time.Duration(minutes) * time.Minute), Valid: true}
}

func allowAttempt(w http.ResponseWriter, ctx context.Context, q *store.Queries, bucket string, minutes, max int) bool {
	count, err := q.CountAuthAttempt(ctx, store.CountAuthAttemptParams{Bucket: bucket, ExpiresAt: future(minutes)})
	if err != nil {
		unavailable(w, "count sign-in attempts")
		return false
	}
	if int(count) > max {
		w.Header().Set("Retry-After", "60")
		failure(w, http.StatusTooManyRequests, "请求过于频繁，请稍后重试")
		return false
	}
	return true
}

func (s service) requireLoginOrigin(w http.ResponseWriter, req *http.Request) bool {
	if s.formal.checkOrigin(req) {
		return true
	}
	failure(w, http.StatusForbidden, "请通过正式工作台地址发起操作")
	return false
}

func (s service) issueCaptcha(w http.ResponseWriter, req *http.Request) {
	if !s.requireLoginOrigin(w, req) {
		return
	}
	ctx := withAuditIP(req).Context()
	address := sourceIP(ctx)
	q := store.New(s.db)
	clientKey := s.formal.rateKey("client", address)
	if !allowAttempt(w, ctx, q, "captcha-global", 1, 360) ||
		!allowAttempt(w, ctx, q, s.formal.rateKey("captcha-ip", address), 5, 35) {
		return
	}
	if q.ClearExpiredCaptcha(ctx) != nil || q.ClearExpiredAuthRate(ctx) != nil {
		unavailable(w, "expire login challenge")
		return
	}
	id, _, err := newBrowserSession()
	if err != nil {
		unavailable(w, "generate login challenge")
		return
	}
	answer, image, err := identity.Captcha()
	if err != nil {
		unavailable(w, "render login challenge")
		return
	}
	err = q.StoreCaptcha(ctx, store.StoreCaptchaParams{ID: id, ClientKey: clientKey,
		Answer: s.formal.fingerprint("captcha", id+":"+answer), ExpiresAt: future(3)})
	if err != nil {
		unavailable(w, "store login challenge")
		return
	}
	reply(w, http.StatusOK, map[string]string{"id": id, "image": base64.StdEncoding.EncodeToString(image)})
}

func formalRejected(w http.ResponseWriter) {
	failure(w, http.StatusUnauthorized, "用户名、密码或验证码有误")
}

func (s service) formalSignIn(w http.ResponseWriter, req *http.Request) {
	if !s.requireLoginOrigin(w, req) {
		return
	}
	var input struct {
		Username  string `json:"username"`
		Password  string `json:"password"`
		Challenge string `json:"challenge"`
		Captcha   string `json:"captcha"`
	}
	if !readJSON(w, req, &input) {
		return
	}
	username := identity.Username(input.Username)
	if username == "" || len(input.Password) == 0 || len(input.Password) > 512 || len(input.Challenge) != 43 || len(input.Captcha) > 20 {
		formalRejected(w)
		return
	}
	ctx := withAuditIP(req).Context()
	q := store.New(s.db)
	address := sourceIP(ctx)
	if !allowAttempt(w, ctx, q, "login-global", 1, 180) ||
		!allowAttempt(w, ctx, q, s.formal.rateKey("login-ip", address), 10, 45) {
		return
	}
	answer, err := q.ConsumeCaptcha(ctx, store.ConsumeCaptchaParams{ID: input.Challenge, ClientKey: s.formal.rateKey("client", address)})
	if err != nil && !errors.Is(err, pgx.ErrNoRows) {
		unavailable(w, "consume login challenge")
		return
	}
	inputAnswer := strings.TrimSpace(input.Captcha)
	if !hmac.Equal(answer, s.formal.fingerprint("captcha", input.Challenge+":"+inputAnswer)) {
		formalRejected(w)
		return
	}
	if !allowAttempt(w, ctx, q, s.formal.rateKey("login-account", username), 10, 8) {
		return
	}
	row, err := q.PasswordByUsername(ctx, username)
	if err != nil && !errors.Is(err, pgx.ErrNoRows) {
		unavailable(w, "lookup login account")
		return
	}
	known := err == nil
	record := s.formal.dummy
	if known {
		record = identity.Password{Salt: row.Salt, Digest: row.Digest}
	}
	if !s.acquirePasswordSlot(w) {
		return
	}
	matched := identity.CheckPassword(input.Password, record)
	<-s.formal.slots
	if !matched || !known || !row.AccountEnabled || !row.TemporaryPasswordExpired.Valid || row.TemporaryPasswordExpired.Bool {
		_ = q.RecordUnknownLogin(ctx)
		formalRejected(w)
		return
	}

	user := cases.Identity{Department: row.Department, Name: row.Name}
	var account store.AccountAccessRow
	var secret string
	var expires time.Time
	err = pgx.BeginFunc(ctx, s.db, func(tx pgx.Tx) error {
		transaction := store.New(tx)
		// Serialize with password rotation so a stale password cannot create a new session.
		current, err := transaction.LockPassword(ctx, row.Code)
		if err != nil {
			return err
		}
		if !hmac.Equal(current, row.Digest) {
			return pgx.ErrNoRows
		}
		account, secret, expires, err = createSession(ctx, req, transaction, user, formalSessionTTL, true)
		return err
	})
	switch {
	case err != nil && !errors.Is(err, pgx.ErrNoRows):
		unavailable(w, "create formal session")
	case !account.AccountEnabled || secret == "":
		formalRejected(w)
	default:
		writeBrowserSession(w, secret, expires, int(formalSessionTTL.Seconds()), true)
		replyIdentity(w, user, account, true, row.MustChangePassword)
	}
}

func (s service) acquirePasswordSlot(w http.ResponseWriter) bool {
	select {
	case s.formal.slots <- struct{}{}:
		return true
	default:
		w.Header().Set("Retry-After", "3")
		failure(w, http.StatusTooManyRequests, "登录服务繁忙，请稍后重试")
		return false
	}
}

func (s service) changeFormalPassword(w http.ResponseWriter, req *http.Request, user cases.Identity) {
	var input struct {
		Current string `json:"current"`
		Next    string `json:"next"`
	}
	if !readJSON(w, req, &input) {
		return
	}
	if len(input.Current) > 512 || len(input.Next) > 512 || input.Current == input.Next {
		failure(w, http.StatusBadRequest, "请输入不同的新密码")
		return
	}
	ctx := req.Context()
	account := accountAccess(ctx)
	q := store.New(s.db)
	if !allowAttempt(w, ctx, q, s.formal.rateKey("password-change", account.Code), 10, 8) {
		return
	}
	row, err := q.PasswordByAccount(ctx, account.Code)
	if err != nil {
		unavailable(w, "read current password")
		return
	}
	if !s.acquirePasswordSlot(w) {
		return
	}
	matched := identity.CheckPassword(input.Current, identity.Password{Salt: row.Salt, Digest: row.Digest})
	var next identity.Password
	if matched {
		next, err = identity.HashPassword(input.Next)
	}
	<-s.formal.slots
	if !matched {
		failure(w, http.StatusForbidden, "当前密码有误")
		return
	}
	if err != nil {
		failure(w, http.StatusBadRequest, err.Error())
		return
	}
	changed := false
	err = pgx.BeginFunc(ctx, s.db, func(tx pgx.Tx) error {
		transaction := store.New(tx)
		count, err := transaction.UpdateOwnPassword(ctx, store.UpdateOwnPasswordParams{
			AccountCode: account.Code, Salt: next.Salt, PreviousDigest: row.Digest, NewDigest: next.Digest,
		})
		if err != nil || count != 1 {
			return err
		}
		changed = true
		if err := transaction.RevokeAccountSessions(ctx, account.Code); err != nil {
			return err
		}
		return audit(ctx, tx, user, "admin_password_changed", account.Code)
	})
	switch {
	case err != nil:
		unavailable(w, "rotate password")
	case !changed:
		failure(w, http.StatusConflict, "密码已更新，请重新登录")
	default:
		writeBrowserSession(w, "", time.Unix(0, 0), -1, true)
		reply(w, http.StatusOK, struct{}{})
	}
}
