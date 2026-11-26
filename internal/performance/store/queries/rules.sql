-- name: CanManagePerformanceRules :one
SELECT EXISTS (
    SELECT 1 FROM pilot_directory_person
    WHERE department = sqlc.arg(department) AND name = sqlc.arg(actor) AND account_enabled AND performance_rule_admin
)::boolean;

-- name: RuleSharePeople :many
SELECT code, name FROM pilot_directory_person WHERE department = $1 ORDER BY code;

-- name: ListRuleSets :many
SELECT r.id, r.kind, r.name, r.principal, r.case_type, r.placement, r.placement_sub,
    COALESCE(active.version, 0)::integer AS active_version,
    COALESCE(active.enabled, false)::boolean AS active_enabled,
    active.effective_on AS active_on,
    COALESCE(draft.version, 0)::integer AS draft_version,
    upcoming.effective_on AS next_on
FROM performance_rule_set r
LEFT JOIN LATERAL (
    SELECT version, enabled, effective_on FROM performance_rule_version
    WHERE rule_id = r.id AND published_at IS NOT NULL AND effective_on <= sqlc.arg(as_of)::date
    ORDER BY effective_on DESC LIMIT 1
) active ON true
LEFT JOIN LATERAL (
    SELECT version FROM performance_rule_version
    WHERE rule_id = r.id AND published_at IS NULL AND sqlc.arg(can_manage)::boolean
) draft ON true
LEFT JOIN LATERAL (
    SELECT effective_on FROM performance_rule_version
    WHERE rule_id = r.id AND published_at IS NOT NULL AND effective_on > sqlc.arg(as_of)::date
    ORDER BY effective_on LIMIT 1
) upcoming ON true
WHERE r.department = sqlc.arg(department) AND r.kind = sqlc.arg(kind)
AND (sqlc.arg(can_manage)::boolean OR active.version IS NOT NULL OR upcoming.effective_on IS NOT NULL)
AND (sqlc.arg(keyword)::text = '' OR strpos(lower(r.name), lower(sqlc.arg(keyword))) > 0
    OR strpos(lower(r.principal), lower(sqlc.arg(keyword))) > 0
    OR strpos(lower(r.case_type), lower(sqlc.arg(keyword))) > 0
    OR strpos(lower(r.placement), lower(sqlc.arg(keyword))) > 0
    OR strpos(lower(r.placement_sub), lower(sqlc.arg(keyword))) > 0)
ORDER BY r.name, r.id LIMIT 13 OFFSET sqlc.arg(start_at);

-- name: ReadRuleSet :one
SELECT r.* FROM performance_rule_set r WHERE r.id = sqlc.arg(id) AND department = sqlc.arg(department)
AND (sqlc.arg(can_manage)::boolean OR EXISTS (
    SELECT 1 FROM performance_rule_version v WHERE v.rule_id = r.id AND v.published_at IS NOT NULL
));

-- name: LockRuleSet :one
SELECT * FROM performance_rule_set WHERE id = sqlc.arg(id) AND department = sqlc.arg(department) FOR UPDATE;

-- name: ListRuleVersions :many
SELECT * FROM performance_rule_version
WHERE rule_id = sqlc.arg(rule_id) AND (sqlc.arg(can_manage)::boolean OR published_at IS NOT NULL)
ORDER BY version DESC LIMIT 13 OFFSET sqlc.arg(start_at);

-- name: LatestRuleVersion :one
SELECT * FROM performance_rule_version WHERE rule_id = $1 ORDER BY version DESC LIMIT 1;

-- name: LatestPublishedRule :one
SELECT effective_on FROM performance_rule_version
WHERE rule_id = $1 AND published_at IS NOT NULL ORDER BY effective_on DESC LIMIT 1;

-- name: RuleAtDate :one
SELECT version FROM performance_rule_version
WHERE rule_id = sqlc.arg(rule_id) AND published_at IS NOT NULL AND effective_on <= sqlc.arg(as_of)::date
ORDER BY effective_on DESC LIMIT 1;

-- name: CreateRuleSet :execrows
INSERT INTO performance_rule_set (id, department, kind, name, principal, case_type, placement, placement_sub)
VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
ON CONFLICT (department,kind,principal,case_type,placement,placement_sub) DO NOTHING;

-- name: CreateRuleDraft :exec
INSERT INTO performance_rule_version (rule_id, version, effective_on, enabled, settings, saved_by)
VALUES ($1,$2,$3,$4,$5,$6);

-- name: UpdateRuleDraft :exec
UPDATE performance_rule_version SET
    revision = revision + 1, effective_on = sqlc.arg(effective_on), enabled = sqlc.arg(enabled),
    settings = sqlc.arg(settings), saved_at = clock_timestamp(), saved_by = sqlc.arg(saved_by)
WHERE rule_id = sqlc.arg(rule_id) AND version = sqlc.arg(version) AND published_at IS NULL;

-- name: PublishRuleDraft :exec
UPDATE performance_rule_version SET published_at = clock_timestamp(), published_by = sqlc.arg(actor)::text
WHERE rule_id = sqlc.arg(rule_id) AND version = sqlc.arg(version) AND published_at IS NULL;
