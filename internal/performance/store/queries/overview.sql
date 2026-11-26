-- name: OverviewMonths :many
SELECT data_month, count(*) AS agents, sum(principal_cents)::bigint AS principal_cents,
       sum(recovered_cents)::bigint AS recovered_cents, sum(commission_cents)::bigint AS commission_cents
FROM pilot_performance_row
WHERE department = sqlc.arg(department)
  AND data_month BETWEEN sqlc.arg(start_month)::date AND sqlc.arg(end_month)::date
  AND (sqlc.arg(agent)::text = '' OR agent = sqlc.arg(agent))
GROUP BY data_month
ORDER BY data_month;

-- name: OverviewAgents :many
SELECT DISTINCT agent
FROM pilot_performance_row
WHERE department = sqlc.arg(department)
  AND data_month BETWEEN sqlc.arg(start_month)::date AND sqlc.arg(end_month)::date
ORDER BY agent;

-- name: OverviewRanking :many
WITH ranked AS (
    SELECT agent, recovered_cents, recovery_bps, weight_score,
        rank() OVER (ORDER BY CASE WHEN sqlc.arg(sort_key)::text = 'weight' THEN weight_score ELSE recovery_bps END DESC) AS position
    FROM pilot_performance_row
    WHERE department = sqlc.arg(department) AND data_month = sqlc.arg(end_month)::date
)
SELECT agent, recovered_cents, recovery_bps, weight_score, position
FROM ranked
WHERE sqlc.arg(agent)::text = '' OR agent = sqlc.arg(agent)
ORDER BY position, agent
LIMIT 8;

-- name: ListPerformanceRows :many
SELECT agent, principal_cents, recovered_cents, recovery_bps, weight_score, commission_cents
FROM pilot_performance_row
WHERE department = sqlc.arg(department) AND data_month = sqlc.arg(data_month)::date
  AND (sqlc.arg(employee)::text = '' OR agent = sqlc.arg(employee))
ORDER BY CASE WHEN sqlc.arg(sort_key)::text = 'weight' THEN weight_score ELSE recovery_bps END DESC, agent
LIMIT 11 OFFSET sqlc.arg(start_at);
