-- name: CPMSImportList :many
SELECT id::text AS id, filename, imported_at, total_count, success_count, withdrawn_at
FROM cpms_import_file
WHERE department = $1 AND kind = $2
ORDER BY imported_at DESC, id DESC
LIMIT sqlc.arg(page_limit) OFFSET sqlc.arg(page_offset);

-- name: CPMSImportFile :one
SELECT id::text AS id, filename, imported_at, total_count, success_count, withdrawn_at
FROM cpms_import_file
WHERE department = $1 AND kind = $2 AND id = sqlc.arg(file_id)::uuid;

-- name: CPMSImportBatches :many
SELECT batch_number, count(*)::int AS total_count,
       count(*) FILTER (WHERE problem = '')::int AS success_count,
       bool_and(withdrawn_at IS NOT NULL)::bool AS withdrawn
FROM cpms_import_line
WHERE file_id = $1 AND batch_number <> ''
GROUP BY batch_number
ORDER BY batch_number
LIMIT sqlc.arg(page_limit) OFFSET sqlc.arg(page_offset);

-- name: CPMSImportLines :many
SELECT line_number, batch_number, source_case_id, cells, problem, withdrawn_at
FROM cpms_import_line
WHERE file_id = $1
AND (sqlc.arg(batch_filter)::text = '' OR batch_number = sqlc.arg(batch_filter))
AND (NOT sqlc.arg(failed_only)::boolean OR problem <> '')
ORDER BY line_number
LIMIT sqlc.arg(page_limit) OFFSET sqlc.arg(page_offset);

-- name: ActiveCPMSImport :one
SELECT id::text FROM cpms_import_file
WHERE department = $1 AND kind = $2 AND digest = $3 AND withdrawn_at IS NULL;

-- name: CreateCPMSImport :one
INSERT INTO cpms_import_file (department, kind, filename, digest, total_count, success_count, imported_by)
VALUES ($1, $2, $3, $4, $5, $6, $7)
ON CONFLICT (department, kind, digest) WHERE withdrawn_at IS NULL DO NOTHING
RETURNING id;

-- name: InsertCPMSImportLine :copyfrom
INSERT INTO cpms_import_line (file_id, line_number, batch_number, source_case_id, cells, problem)
VALUES ($1, $2, $3, $4, $5, $6);

-- name: LockCPMSImport :one
SELECT withdrawn_at FROM cpms_import_file
WHERE department = $1 AND kind = $2 AND id = sqlc.arg(file_id)::uuid FOR UPDATE;

-- name: WithdrawCPMSImport :exec
UPDATE cpms_import_file SET withdrawn_at = clock_timestamp() WHERE id = $1 AND withdrawn_at IS NULL;

-- name: WithdrawCPMSImportBatch :execrows
UPDATE cpms_import_line SET withdrawn_at = clock_timestamp()
WHERE file_id = $1 AND batch_number = $2 AND withdrawn_at IS NULL;
