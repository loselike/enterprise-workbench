-- name: AccountAccess :one
SELECT code, account_enabled, system_admin, audit_reader FROM pilot_directory_person
WHERE name = sqlc.arg(actor) AND department = sqlc.arg(department);

-- name: ListManagedAccounts :many
SELECT code, name, job, account_enabled, account_revision, communication_admin,
       performance_rule_admin, performance_settlement_admin, system_admin, audit_reader
FROM pilot_directory_person
WHERE department = sqlc.arg(department)
    AND (sqlc.narg(enabled)::boolean IS NULL OR account_enabled = sqlc.narg(enabled))
    AND (sqlc.arg(keyword)::text = '' OR strpos(lower(code), lower(sqlc.arg(keyword))) > 0
         OR strpos(lower(name), lower(sqlc.arg(keyword))) > 0)
ORDER BY code LIMIT 13 OFFSET sqlc.arg(start_at);

-- name: LockManagedAccount :one
SELECT code, name, job, account_enabled, account_revision, communication_admin,
       performance_rule_admin, performance_settlement_admin, system_admin, audit_reader
FROM pilot_directory_person
WHERE department = sqlc.arg(department) AND code = sqlc.arg(code)
FOR UPDATE;

-- name: UpdateManagedAccount :exec
UPDATE pilot_directory_person SET
    account_enabled = sqlc.arg(enabled), communication_admin = sqlc.arg(communication),
    performance_rule_admin = sqlc.arg(performance_rules), performance_settlement_admin = sqlc.arg(settlement),
    account_revision = account_revision + 1,
    last_seen = CASE WHEN sqlc.arg(enabled) THEN last_seen END
WHERE department = sqlc.arg(department) AND code = sqlc.arg(code);

-- name: RecordAccountChange :exec
INSERT INTO pilot_audit (department, actor, action, target, source_ip, account_change)
VALUES (sqlc.arg(department), sqlc.arg(actor), 'admin_account_changed', sqlc.arg(target),
        NULLIF(sqlc.arg(client_ip)::text,'')::inet, sqlc.arg(summary)::jsonb);

-- name: ListOperationAudit :many
SELECT id, actor, action, target, COALESCE(host(source_ip),'')::text AS ip, result, created_at, account_change
FROM pilot_audit
WHERE department = sqlc.arg(department)
    AND (sqlc.narg(since)::timestamptz IS NULL OR created_at >= sqlc.narg(since))
    AND (sqlc.narg(until)::timestamptz IS NULL OR created_at < sqlc.narg(until))
    AND (sqlc.arg(outcome)::text = '' OR (result = 'success') = (sqlc.arg(outcome) = 'success'))
    AND (sqlc.arg(keyword)::text = '' OR strpos(lower(actor),lower(sqlc.arg(keyword))) > 0
         OR strpos(lower(action),lower(sqlc.arg(keyword))) > 0
         OR strpos(lower(target),lower(sqlc.arg(keyword))) > 0)
ORDER BY id DESC LIMIT 13 OFFSET sqlc.arg(start_at);

-- name: RecordLogin :exec
INSERT INTO pilot_login_event (department, actor, outcome, source_ip)
VALUES (sqlc.arg(department), sqlc.arg(actor), sqlc.arg(outcome), NULLIF(sqlc.arg(client_ip)::text,'')::inet);

-- name: RecordUnknownLogin :exec
INSERT INTO pilot_login_event (outcome, created_at)
VALUES ('unknown', date_trunc('minute', clock_timestamp()))
ON CONFLICT (created_at) WHERE department = '' DO NOTHING;

-- name: ListLoginAudit :many
SELECT id, actor, outcome, COALESCE(host(source_ip),'')::text AS ip, created_at
FROM pilot_login_event
WHERE (department = sqlc.arg(department) OR department = '')
    AND (sqlc.narg(since)::timestamptz IS NULL OR created_at >= sqlc.narg(since))
    AND (sqlc.narg(until)::timestamptz IS NULL OR created_at < sqlc.narg(until))
    AND (sqlc.arg(result_filter)::text = '' OR (outcome = 'success') = (sqlc.arg(result_filter) = 'success'))
    AND (sqlc.arg(keyword)::text = '' OR strpos(lower(actor),lower(sqlc.arg(keyword))) > 0)
ORDER BY created_at DESC, id DESC LIMIT 13 OFFSET sqlc.arg(start_at);
