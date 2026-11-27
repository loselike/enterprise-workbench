-- name: CPMSWorkspaceCase :one
SELECT source_case_id, batch_number, COALESCE(cells->>6, '')::text AS case_number, cells
FROM cpms_active_import_row
WHERE scope_key = $1 AND kind = 'assignment'
    AND file_id = sqlc.arg(file_id)::uuid AND line_number = sqlc.arg(line_number)::int;

-- name: ActiveCPMSCaseCount :one
SELECT count(*)::bigint FROM cpms_active_import_row
WHERE scope_key = $1 AND kind = 'assignment' AND source_case_id = $2;

-- name: CPMSCaseRepayments :many
SELECT file_id::text AS file_id, line_number, cells
FROM cpms_active_import_row
WHERE scope_key = $1 AND kind = 'repayment' AND source_case_id = $2
ORDER BY cells->>1 DESC, imported_at DESC, file_id, line_number
LIMIT sqlc.arg(page_limit) OFFSET sqlc.arg(page_offset);
