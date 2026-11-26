-- name: InsertRTXGroup :one
INSERT INTO pilot_chat_group (rtx_source_id, title)
VALUES ($1, $2)
ON CONFLICT (rtx_source_id) DO NOTHING
RETURNING id;

-- name: InsertRTXGroupMembers :exec
INSERT INTO workbench_rtx_group_member (source_group_id, source_user_id)
SELECT sqlc.arg(source_group_id), id FROM unnest(sqlc.arg(source_user_ids)::text[]) AS ids(id);

-- name: ExistingRTXGroup :one
SELECT g.title,
    COALESCE(array_agg(m.source_user_id ORDER BY m.source_user_id) FILTER (WHERE m.source_user_id IS NOT NULL), ARRAY[]::text[])::text[] AS members
FROM pilot_chat_group g
LEFT JOIN workbench_rtx_group_member m ON m.source_group_id = g.rtx_source_id
WHERE g.rtx_source_id = $1
GROUP BY g.id;
