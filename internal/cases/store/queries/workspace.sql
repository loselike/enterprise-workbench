-- name: ListWorkspaceCases :many
WITH matching AS (
    SELECT c.id, c.source_case_id, c.case_serial, c.source_system, c.source_batch_code,
        NULLIF(c.current_assignee, '') AS current_assignee, c.imported,
        CASE sqlc.arg(sort_by)::text
            WHEN 'serial' THEN c.case_serial
            WHEN 'batch' THEN c.source_batch_code
            WHEN 'system' THEN c.source_system
            WHEN 'assignee' THEN NULLIF(c.current_assignee, '')
            ELSE c.source_case_id
        END AS sort_value
    FROM case_workspace_record c
    WHERE c.scope_key = sqlc.arg(scope_key)::text
        AND (sqlc.arg(keyword)::text = '' OR
            strpos(lower(c.source_case_id), lower(sqlc.arg(keyword))) > 0 OR
            strpos(lower(c.case_serial), lower(sqlc.arg(keyword))) > 0 OR
            strpos(lower(c.source_batch_code), lower(sqlc.arg(keyword))) > 0)
        AND (sqlc.arg(batch_code)::text = '' OR lower(c.source_batch_code) = lower(sqlc.arg(batch_code)))
        AND (sqlc.arg(source_system)::text = '' OR c.source_system = sqlc.arg(source_system))
        AND (sqlc.arg(assignee)::text = '' OR c.current_assignee = sqlc.arg(assignee))
        AND (sqlc.arg(ownership)::text = ''
            OR (sqlc.arg(ownership) = 'imported' AND c.imported)
            OR (sqlc.arg(ownership) = 'assigned' AND NOT c.imported AND NULLIF(c.current_assignee, '') IS NOT NULL)
            OR (sqlc.arg(ownership) = 'unassigned' AND NOT c.imported AND NULLIF(c.current_assignee, '') IS NULL))
), totals AS (
    SELECT count(*)::bigint AS total FROM matching
), selection AS (
    SELECT *, row_number() OVER (
        ORDER BY CASE WHEN NOT sqlc.arg(descending)::boolean THEN sort_value END ASC NULLS LAST,
            CASE WHEN sqlc.arg(descending) THEN sort_value END DESC NULLS LAST, id
    ) AS position
    FROM matching
)
SELECT totals.total,
    COALESCE(selection.id, '')::text AS id,
    COALESCE(selection.source_case_id, '')::text AS source_case_id,
    COALESCE(selection.case_serial, '')::text AS case_serial,
    COALESCE(selection.source_system, '')::text AS source_system,
    COALESCE(selection.source_batch_code, '')::text AS source_batch_code,
    COALESCE(selection.current_assignee, '')::text AS current_assignee,
    COALESCE(selection.imported, false)::bool AS imported
FROM totals
LEFT JOIN selection ON selection.position > LEAST(sqlc.arg(start_at)::bigint, GREATEST(total - 1, 0) / sqlc.arg(page_size)::bigint * sqlc.arg(page_size))
    AND selection.position <= LEAST(sqlc.arg(start_at), GREATEST(total - 1, 0) / sqlc.arg(page_size) * sqlc.arg(page_size)) + sqlc.arg(page_size)
ORDER BY selection.position;

-- name: WorkspaceCaseOptions :one
SELECT COALESCE(array_agg(DISTINCT source_system ORDER BY source_system), '{}')::text[] AS systems,
    COALESCE(array_agg(DISTINCT current_assignee ORDER BY current_assignee)
        FILTER (WHERE NULLIF(current_assignee, '') IS NOT NULL), '{}')::text[] AS assignees
FROM case_workspace_record
WHERE scope_key = sqlc.arg(scope_key)::text;
