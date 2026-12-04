-- name: AccountAccess :one
SELECT code, account_enabled, system_admin, audit_reader FROM pilot_directory_person
WHERE name = sqlc.arg(actor) AND department = sqlc.arg(department);

-- name: PersonalProfile :one
SELECT p.code, p.name, d.name AS department, p.job, p.extension,
       COALESCE(w.username, '')::text AS login, p.communication_admin, p.performance_rule_admin,
       p.performance_settlement_admin, p.case_assignee, p.system_admin, p.audit_reader, p.business_permissions
FROM pilot_directory_person p
JOIN workbench_department d ON d.id = p.department
LEFT JOIN workbench_password w ON w.account_code = p.code
WHERE p.code = sqlc.arg(code) AND p.account_enabled;

-- name: ListManagedAccounts :many
SELECT p.code, p.name, p.department, p.job, p.account_enabled, p.account_revision, p.communication_admin,
       p.performance_rule_admin, p.performance_settlement_admin, p.case_assignee, p.system_admin, p.audit_reader, p.chat_cross_department, p.business_permissions,
       COALESCE(w.username, r.source_login, '') AS login,
       COALESCE(r.managed_account AND w.account_code IS NULL, false)::boolean AS needs_credentials,
       (w.account_code IS NOT NULL)::boolean AS has_credentials
FROM pilot_directory_person p
LEFT JOIN workbench_registration r ON r.provisioned_code = p.code
LEFT JOIN workbench_password w ON w.account_code = p.code
WHERE ((p.department = sqlc.arg(department) AND (NOT COALESCE(r.managed_account, false) OR w.account_code IS NOT NULL))
        OR (sqlc.arg(allow_rtx)::boolean AND r.managed_account))
    AND (sqlc.narg(enabled)::boolean IS NULL OR p.account_enabled = sqlc.narg(enabled))
    AND (NOT sqlc.arg(only_pending)::boolean OR (r.managed_account AND w.account_code IS NULL))
    AND (sqlc.arg(keyword)::text = '' OR strpos(lower(p.code), lower(sqlc.arg(keyword))) > 0
         OR strpos(lower(p.name), lower(sqlc.arg(keyword))) > 0
         OR strpos(lower(COALESCE(w.username, r.source_login, '')), lower(sqlc.arg(keyword))) > 0)
    AND CASE sqlc.arg(role)::text
        WHEN '' THEN true
        WHEN 'communication' THEN p.communication_admin
        WHEN 'performanceRules' THEN p.performance_rule_admin
        WHEN 'settlement' THEN p.performance_settlement_admin
        WHEN 'caseAssignee' THEN p.case_assignee
        WHEN 'system' THEN p.system_admin
        WHEN 'audit' THEN p.audit_reader
        ELSE sqlc.arg(role)::text = ANY(p.business_permissions)
    END
ORDER BY COALESCE(sqlc.arg(allow_rtx)::boolean AND r.managed_account, false) DESC, p.code
LIMIT sqlc.arg(max_rows) OFFSET sqlc.arg(start_at);

-- name: CountManagedRoleMembers :one
SELECT count(*) FILTER (WHERE p.communication_admin) AS communication,
       count(*) FILTER (WHERE p.performance_rule_admin) AS performance_rules,
       count(*) FILTER (WHERE p.performance_settlement_admin) AS settlement,
       count(*) FILTER (WHERE p.case_assignee) AS case_assignee,
       count(*) FILTER (WHERE p.system_admin) AS system_admin,
       count(*) FILTER (WHERE p.audit_reader) AS audit_reader,
       count(*) FILTER (WHERE 'caseImport' = ANY(p.business_permissions)) AS case_import,
       count(*) FILTER (WHERE 'caseAssign' = ANY(p.business_permissions)) AS case_assign,
       count(*) FILTER (WHERE 'caseReassign' = ANY(p.business_permissions)) AS case_reassign,
       count(*) FILTER (WHERE 'cpmsImport' = ANY(p.business_permissions)) AS cpms_import,
       count(*) FILTER (WHERE 'cpmsWithdraw' = ANY(p.business_permissions)) AS cpms_withdraw,
       count(*) FILTER (WHERE 'performanceDetail' = ANY(p.business_permissions)) AS performance_detail,
       count(*) FILTER (WHERE 'performanceExport' = ANY(p.business_permissions)) AS performance_export
FROM pilot_directory_person p
LEFT JOIN workbench_registration r ON r.provisioned_code = p.code
LEFT JOIN workbench_password w ON w.account_code = p.code
WHERE ((p.department = sqlc.arg(department) AND (NOT COALESCE(r.managed_account, false) OR w.account_code IS NOT NULL))
        OR (sqlc.arg(allow_rtx)::boolean AND r.managed_account));

-- name: LockManagedAccount :one
SELECT p.code, p.name, p.department, p.job, p.account_enabled, p.account_revision, p.communication_admin,
       p.performance_rule_admin, p.performance_settlement_admin, p.case_assignee, p.system_admin, p.audit_reader, p.chat_cross_department, p.business_permissions,
       COALESCE(w.username, r.source_login, '') AS login,
       COALESCE(r.managed_account AND w.account_code IS NULL, false)::boolean AS needs_credentials,
       (w.account_code IS NOT NULL)::boolean AS has_credentials
FROM pilot_directory_person p
LEFT JOIN workbench_registration r ON r.provisioned_code = p.code
LEFT JOIN workbench_password w ON w.account_code = p.code
WHERE p.code = sqlc.arg(code) AND
    ((p.department = sqlc.arg(department) AND (NOT COALESCE(r.managed_account, false) OR w.account_code IS NOT NULL))
     OR (sqlc.arg(allow_rtx)::boolean AND r.managed_account))
FOR UPDATE OF p;

-- name: UpdateManagedAccount :exec
UPDATE pilot_directory_person SET
    account_enabled = sqlc.arg(enabled), communication_admin = sqlc.arg(communication),
    performance_rule_admin = sqlc.arg(performance_rules), performance_settlement_admin = sqlc.arg(settlement),
    case_assignee = sqlc.arg(case_assignee), business_permissions = sqlc.arg(business_permissions)::text[], account_revision = account_revision + 1,
    last_seen = CASE WHEN sqlc.arg(enabled) THEN last_seen END
WHERE department = sqlc.arg(department) AND code = sqlc.arg(code);

-- name: SetCrossDepartmentChat :exec
UPDATE pilot_directory_person SET chat_cross_department=sqlc.arg(allowed)
WHERE code=sqlc.arg(code);

-- name: RecordOperation :exec
INSERT INTO pilot_audit (department, actor, action, target, source_ip)
VALUES (sqlc.arg(department), sqlc.arg(actor), sqlc.arg(action), sqlc.arg(target), NULLIF(sqlc.arg(client_ip)::text, '')::inet);

-- name: RecordAccountChange :exec
INSERT INTO pilot_audit (department, actor, action, target, source_ip, account_change)
VALUES (sqlc.arg(department), sqlc.arg(actor), 'admin_account_changed', sqlc.arg(target),
        NULLIF(sqlc.arg(client_ip)::text,'')::inet, sqlc.arg(summary)::jsonb);

-- name: ListOperationAudit :many
SELECT id, actor, action, target, COALESCE(host(source_ip),'')::text AS ip, result, created_at, account_change
FROM pilot_audit
WHERE department = sqlc.arg(department)
    AND (sqlc.arg(event_id)::bigint = 0 OR id = sqlc.arg(event_id)::bigint)
    AND (sqlc.arg(before_id)::bigint = 0 OR id < sqlc.arg(before_id)::bigint)
    AND (sqlc.narg(since)::timestamptz IS NULL OR created_at >= sqlc.narg(since))
    AND (sqlc.narg(until)::timestamptz IS NULL OR created_at < sqlc.narg(until))
    AND CASE sqlc.arg(outcome)::text
        WHEN '' THEN true
        WHEN 'failure' THEN result <> 'success'
        ELSE result = sqlc.arg(outcome)
    END
    AND (sqlc.arg(event_action)::text = '' OR action = sqlc.arg(event_action))
    AND (sqlc.arg(operator)::text = '' OR strpos(lower(actor), lower(sqlc.arg(operator))) > 0)
    AND (sqlc.arg(target_filter)::text = '' OR lower(target) = lower(sqlc.arg(target_filter))
        OR (action = 'communication_person_policy' AND lower(sqlc.arg(target_filter)) = ANY(string_to_array(lower(target), ','))))
    AND (cardinality(sqlc.arg(patterns)::text[]) = 0
        OR (action LIKE ANY(sqlc.arg(patterns)::text[])) <> sqlc.arg(exclude_patterns)::boolean)
    AND (sqlc.arg(keyword)::text = '' OR strpos(lower(actor),lower(sqlc.arg(keyword))) > 0
         OR strpos(lower(action),lower(sqlc.arg(keyword))) > 0
         OR strpos(lower(target),lower(sqlc.arg(keyword))) > 0
         OR host(source_ip) = sqlc.arg(keyword))
ORDER BY id DESC LIMIT sqlc.arg(max_rows) OFFSET sqlc.arg(start_at);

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
    AND CASE sqlc.arg(account_type)::text
        WHEN 'known' THEN department <> ''
        WHEN 'unknown' THEN department = ''
        ELSE true
    END
    AND (sqlc.arg(event_id)::bigint = 0 OR id = sqlc.arg(event_id)::bigint)
    AND (sqlc.narg(before_time)::timestamptz IS NULL OR (created_at, id) < (sqlc.narg(before_time), sqlc.arg(before_id)::bigint))
    AND (sqlc.narg(since)::timestamptz IS NULL OR created_at >= sqlc.narg(since))
    AND (sqlc.narg(until)::timestamptz IS NULL OR created_at < sqlc.narg(until))
    AND CASE sqlc.arg(result_filter)::text
        WHEN '' THEN true WHEN 'failure' THEN outcome <> 'success'
        ELSE outcome = sqlc.arg(result_filter)
    END
    AND (sqlc.arg(operator)::text = '' OR strpos(lower(actor), lower(sqlc.arg(operator))) > 0)
    AND (sqlc.arg(keyword)::text = '' OR strpos(lower(actor),lower(sqlc.arg(keyword))) > 0
        OR host(source_ip) = sqlc.arg(keyword))
ORDER BY created_at DESC, id DESC LIMIT sqlc.arg(max_rows) OFFSET sqlc.arg(start_at);

-- name: LatestCommunicationRuleAudit :many
SELECT DISTINCT ON (target) id, target, action, actor, created_at
FROM pilot_audit
WHERE department = sqlc.arg(department) AND result = 'success'
  AND action IN ('communication_rule_save', 'communication_rule_delete')
  AND target IN ('specified', 'lead', 'same')
ORDER BY target, id DESC;

-- name: CommunicationRuleAuditHistory :many
SELECT id, target, action, actor, created_at
FROM pilot_audit
WHERE department = sqlc.arg(department) AND result = 'success'
  AND action IN ('communication_rule_save', 'communication_rule_delete')
  AND target IN ('specified', 'lead', 'same')
  AND (sqlc.arg(rule_kind)::text = '' OR target = sqlc.arg(rule_kind))
  AND (sqlc.arg(before_id)::bigint = 0 OR id < sqlc.arg(before_id))
ORDER BY id DESC LIMIT 21;
