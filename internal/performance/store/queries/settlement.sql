-- name: CanManageSettlements :one
SELECT EXISTS (
    SELECT 1 FROM pilot_directory_person
    WHERE department = sqlc.arg(department) AND name = sqlc.arg(actor) AND account_enabled AND performance_settlement_admin
)::boolean;

-- name: SettlementForMonth :one
SELECT * FROM performance_settlement WHERE department = sqlc.arg(department) AND data_month = sqlc.arg(data_month)::date;

-- name: LockSettlement :one
SELECT * FROM performance_settlement WHERE id = sqlc.arg(id) AND department = sqlc.arg(department) FOR UPDATE;

-- name: OpenSettlement :execrows
INSERT INTO performance_settlement (id, department, data_month, created_by)
VALUES (sqlc.arg(id), sqlc.arg(department), sqlc.arg(data_month), sqlc.arg(actor))
ON CONFLICT (department, data_month) DO NOTHING;

-- name: SnapshotSettlementLines :execrows
INSERT INTO performance_settlement_line (settlement_id, agent, principal_cents, recovered_cents, recovery_bps, commission_cents)
SELECT sqlc.arg(settlement_id)::text, agent, principal_cents, recovered_cents, recovery_bps, commission_cents
FROM pilot_performance_row WHERE department = sqlc.arg(department) AND data_month = sqlc.arg(data_month)::date;

-- name: SettlementSourceCount :one
SELECT count(*) FROM pilot_performance_row WHERE department = sqlc.arg(department) AND data_month = sqlc.arg(data_month)::date;

-- name: SettlementLineExists :one
SELECT EXISTS (
    SELECT 1 FROM performance_settlement_line WHERE settlement_id = sqlc.arg(settlement_id) AND agent = sqlc.arg(agent)
)::boolean;

-- name: SettlementLines :many
SELECT l.agent, l.principal_cents, l.recovered_cents, l.recovery_bps, l.commission_cents,
    COALESCE(a.delta, 0)::bigint AS adjustment_cents
FROM performance_settlement_line l
LEFT JOIN LATERAL (
    SELECT sum(delta_cents) AS delta FROM performance_settlement_adjustment
    WHERE settlement_id = l.settlement_id AND agent = l.agent
) a ON true
WHERE l.settlement_id = sqlc.arg(settlement_id)
    AND (sqlc.arg(keyword)::text = '' OR strpos(lower(l.agent), lower(sqlc.arg(keyword))) > 0)
ORDER BY l.agent
LIMIT sqlc.narg(fetch_count)::integer OFFSET sqlc.arg(start_at);

-- name: SettlementTotals :one
SELECT count(*) AS line_count, COALESCE(sum(principal_cents),0)::bigint AS principal_cents,
    COALESCE(sum(recovered_cents),0)::bigint AS recovered_cents,
    COALESCE(sum(commission_cents),0)::bigint AS commission_cents,
    COALESCE((SELECT sum(delta_cents) FROM performance_settlement_adjustment a WHERE a.settlement_id = sqlc.arg(settlement_id)),0)::bigint AS adjustment_cents
FROM performance_settlement_line l WHERE l.settlement_id = sqlc.arg(settlement_id);

-- name: SettlementAdjustments :many
SELECT a.id, a.delta_cents, a.reason, a.actor, a.created_at
FROM performance_settlement_adjustment a
WHERE a.settlement_id = sqlc.arg(settlement_id) AND a.agent = sqlc.arg(agent)
ORDER BY a.id DESC LIMIT 13 OFFSET sqlc.arg(start_at);

-- name: AddSettlementAdjustment :one
INSERT INTO performance_settlement_adjustment (settlement_id,agent,delta_cents,reason,actor)
VALUES ($1,$2,$3,$4,$5) RETURNING id;

-- name: ReviseSettlement :exec
UPDATE performance_settlement SET revision = revision + 1 WHERE id = $1;

-- name: FinalizeSettlement :exec
UPDATE performance_settlement SET locked_at = clock_timestamp(), locked_by = sqlc.arg(actor)::text, revision = revision + 1
WHERE id = sqlc.arg(id);

-- name: SettlementByID :one
SELECT * FROM performance_settlement WHERE id = sqlc.arg(id) AND department = sqlc.arg(department);

-- name: LockPerformanceMonth :exec
SELECT pg_advisory_xact_lock(hashtextextended(
    sqlc.arg(department)::text || ':' || to_char(sqlc.arg(data_month)::date, 'YYYY-MM'), 822437
));
