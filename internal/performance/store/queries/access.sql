-- name: PerformanceActor :one
SELECT department,account_enabled,system_admin,performance_rule_admin,performance_settlement_admin
FROM pilot_directory_person WHERE code=$1;

-- name: LockPerformanceActor :one
SELECT department,account_enabled,system_admin,performance_rule_admin,performance_settlement_admin
FROM pilot_directory_person WHERE code=$1 FOR SHARE;
