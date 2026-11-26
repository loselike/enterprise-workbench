-- name: LockAccountForSignIn :one
SELECT code, account_enabled, system_admin, audit_reader FROM pilot_directory_person
WHERE department = sqlc.arg(department) AND name = sqlc.arg(actor)
FOR SHARE;

-- name: AccountForSession :one
SELECT p.code, p.account_enabled, p.system_admin, p.audit_reader, p.department, p.name,
    COALESCE(w.must_change_password, false) AS must_change_password
FROM pilot_browser_session s
JOIN pilot_directory_person p ON p.code = s.account_code
LEFT JOIN workbench_password w ON s.formal AND w.account_code = p.code
WHERE s.token_hash = sqlc.arg(token_hash) AND s.formal = sqlc.arg(formal) AND s.expires_at > now() AND p.account_enabled
    AND (NOT s.formal OR (w.account_code IS NOT NULL
        AND (NOT w.must_change_password OR w.changed_at > now() - interval '24 hours')));

-- name: CreateBrowserSession :exec
INSERT INTO pilot_browser_session (token_hash, account_code, expires_at, formal)
VALUES ($1, $2, $3, $4);

-- name: RevokeBrowserSession :exec
DELETE FROM pilot_browser_session WHERE token_hash = $1;

-- name: RevokeAccountSessions :exec
DELETE FROM pilot_browser_session WHERE account_code = $1;

-- name: DeleteExpiredSessions :exec
DELETE FROM pilot_browser_session WHERE expires_at <= now();
