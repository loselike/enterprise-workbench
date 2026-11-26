-- name: ReadRTXReviewPeople :many
SELECT r.source_id, r.source_login, COALESCE(p.name,r.display_name,'') AS display_name,
    COALESCE(d.name,'') AS department, COALESCE(p.job,r.job_title,'') AS job_title,
    (r.provisioned_code IS NULL)::boolean AS pending
FROM workbench_registration r
LEFT JOIN pilot_directory_person p ON p.code = r.provisioned_code
LEFT JOIN workbench_department d ON d.id = COALESCE(p.department,r.proposed_department)
WHERE r.provisioned_code IS NULL OR EXISTS (
    SELECT 1
    FROM workbench_rtx_group_member own
    JOIN workbench_rtx_group_member m ON m.source_group_id = own.source_group_id
    JOIN workbench_registration pending ON pending.source_id = m.source_user_id AND pending.provisioned_code IS NULL
    WHERE own.source_user_id = r.source_id
)
ORDER BY r.source_id;

-- name: ReadRTXReviewGroups :many
SELECT g.rtx_source_id, g.title, array_agg(m.source_user_id ORDER BY m.source_user_id)::text[] AS members
FROM pilot_chat_group g
JOIN workbench_rtx_group_member m ON m.source_group_id = g.rtx_source_id
JOIN workbench_registration r ON r.source_id = m.source_user_id
GROUP BY g.id
HAVING bool_or(r.provisioned_code IS NULL)
ORDER BY g.rtx_source_id;
