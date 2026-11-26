-- name: GroupThreads :many
SELECT g.id::text AS id, g.title, g.rtx_source_id,
    array_agg(member.name ORDER BY member.code)::text[] AS names,
    array_agg(member.department ORDER BY member.code)::text[] AS departments
FROM workbench_chat_group_member self
JOIN pilot_chat_group g ON g.id = self.group_id
JOIN workbench_chat_group_member member ON member.group_id = g.id
WHERE self.code = sqlc.arg(account_code)
    AND (g.department = sqlc.arg(department) OR (sqlc.arg(formal)::boolean AND g.rtx_source_id IS NOT NULL))
    AND (sqlc.arg(group_id)::text = '' OR g.id::text = sqlc.arg(group_id))
GROUP BY g.id
ORDER BY g.created_at DESC, g.rtx_source_id, g.id;
