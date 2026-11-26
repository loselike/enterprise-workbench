-- name: LockAccountForSignIn :one
SELECT code, account_enabled, system_admin, audit_reader FROM pilot_directory_person
WHERE department = sqlc.arg(department) AND name = sqlc.arg(actor)
FOR SHARE;

-- name: AccountForSession :one
SELECT p.code, p.account_enabled, p.system_admin, p.audit_reader, p.department, p.name
FROM pilot_browser_session s
JOIN pilot_directory_person p ON p.code = s.account_code
WHERE s.token_hash = $1 AND s.expires_at > now() AND p.account_enabled;

-- name: CreateBrowserSession :exec
INSERT INTO pilot_browser_session (token_hash, account_code, expires_at)
VALUES ($1, $2, $3);

-- name: RevokeBrowserSession :exec
DELETE FROM pilot_browser_session WHERE token_hash = $1;

-- name: RevokeAccountSessions :exec
DELETE FROM pilot_browser_session WHERE account_code = $1;

-- name: DeleteExpiredSessions :exec
DELETE FROM pilot_browser_session WHERE expires_at <= now();
