-- name: LockPersonalCase :one
SELECT c.id FROM collection_case c JOIN pilot_directory_person p ON p.code=c.current_assignee AND p.department=c.scope_key
WHERE c.scope_key=sqlc.arg(department)::text AND c.id=sqlc.arg(case_id)::text
AND p.code=sqlc.arg(owner_code)::text AND p.account_enabled
FOR UPDATE OF c FOR SHARE OF p;

-- name: AddFollowup :one
INSERT INTO case_followup (case_id, department, owner_code, title, due_at)
VALUES ($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING RETURNING id::text;

-- name: CloseFollowup :one
UPDATE case_followup SET status=sqlc.arg(outcome)::text,closed_at=now()
WHERE id=sqlc.arg(task_id)::text::uuid AND case_id=sqlc.arg(case_id)::text
AND department=sqlc.arg(department)::text AND owner_code=sqlc.arg(owner_code)::text AND status='open'
RETURNING id::text;

-- name: ListFollowups :many
SELECT f.id::text, f.case_id, c.source_case_id, f.title, f.due_at,
       count(*) OVER ()::bigint AS total, count(*) FILTER (WHERE f.due_at<=now()) OVER ()::bigint AS overdue
FROM case_followup f JOIN collection_case c ON c.id=f.case_id
WHERE f.department=$1 AND f.owner_code=$2 AND f.status='open'
AND c.scope_key=f.department AND c.current_assignee=f.owner_code
ORDER BY f.due_at,f.id LIMIT 12 OFFSET sqlc.arg(start_at)::int;
