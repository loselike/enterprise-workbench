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

-- name: ManagedRTXGroupRosters :many
SELECT g.id::text AS id, g.title,
    array_agg(p.name ORDER BY p.code)::text[] AS names,
    array_agg(p.department ORDER BY p.code)::text[] AS departments
FROM pilot_chat_group g
JOIN workbench_rtx_group_member m ON m.source_group_id = g.rtx_source_id
JOIN workbench_registration r ON r.source_id = m.source_user_id
JOIN pilot_directory_person p ON p.code = r.provisioned_code
GROUP BY g.id
HAVING bool_or(r.managed_account)
ORDER BY g.rtx_source_id;
