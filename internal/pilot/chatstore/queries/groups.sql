-- name: GroupThreads :many
SELECT g.id::text AS id, coalesce(nullif(g.display_title, ''), g.title)::text AS title, g.rtx_source_id, g.cross_department,
    self.visible_after,
    array_agg(member.name ORDER BY member.code)::text[] AS names,
    array_agg(member.department ORDER BY member.code)::text[] AS departments
FROM workbench_chat_group_member self
JOIN pilot_chat_group g ON g.id = self.group_id
JOIN workbench_chat_group_member member ON member.group_id = g.id AND member.formal = self.formal
WHERE self.code = sqlc.arg(account_code) AND self.formal = sqlc.arg(formal)::boolean
    AND (g.department = sqlc.arg(department) OR g.cross_department OR (sqlc.arg(formal)::boolean AND g.rtx_source_id IS NOT NULL))
    AND (sqlc.arg(group_id)::text = '' OR g.id::text = sqlc.arg(group_id))
GROUP BY g.id, self.visible_after
ORDER BY g.created_at DESC, g.rtx_source_id, g.id;

-- name: ManagedRTXGroupRosters :many
SELECT g.id::text AS id, coalesce(nullif(g.display_title, ''), g.title)::text AS title,
    coalesce(array_agg(p.name ORDER BY p.code) FILTER (WHERE p.code IS NOT NULL), '{}')::text[] AS names,
    coalesce(array_agg(p.department ORDER BY p.code) FILTER (WHERE p.code IS NOT NULL), '{}')::text[] AS departments
FROM pilot_chat_group g
LEFT JOIN workbench_chat_group_roster p ON p.group_id = g.id AND NOT p.removed
WHERE EXISTS (
    SELECT 1 FROM workbench_rtx_group_member m
    JOIN workbench_registration r ON r.source_id = m.source_user_id
    WHERE m.source_group_id = g.rtx_source_id AND r.managed_account
)
GROUP BY g.id
ORDER BY g.rtx_source_id;
