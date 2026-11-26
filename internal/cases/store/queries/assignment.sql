-- name: AssignmentCandidates :many
SELECT c.id, c.source_case_id, c.case_serial, b.source_batch_code,
       COALESCE(c.current_assignee, '')::text AS current_assignee
FROM collection_case c JOIN import_batch b ON b.id = c.batch_id
WHERE c.scope_key = sqlc.arg(scope_key) AND c.id = ANY(sqlc.arg(ids)::text[])
ORDER BY c.id;

-- name: ResolveRosterCases :many
SELECT id,case_serial FROM collection_case
WHERE scope_key = sqlc.arg(scope_key) AND case_serial = ANY(sqlc.arg(serials)::text[]);

-- name: LockAssignmentCases :many
SELECT id, COALESCE(current_assignee, '')::text AS current_assignee
FROM collection_case WHERE scope_key = sqlc.arg(scope_key) AND id = ANY(sqlc.arg(ids)::text[])
ORDER BY id FOR UPDATE;

-- name: CreateAssignmentTask :execrows
INSERT INTO case_assignment_task (scope_key, id, mode, actor, fingerprint)
VALUES (sqlc.arg(scope_key), sqlc.arg(id), sqlc.arg(mode), sqlc.arg(actor), sqlc.arg(fingerprint))
ON CONFLICT DO NOTHING;

-- name: ReadAssignmentTask :one
SELECT id, mode, actor, executed_at, fingerprint FROM case_assignment_task
WHERE scope_key = sqlc.arg(scope_key) AND id = sqlc.arg(id);

-- name: UpdateCaseAssignee :exec
UPDATE collection_case SET current_assignee = sqlc.arg(assignee)
WHERE scope_key = sqlc.arg(scope_key) AND id = sqlc.arg(id);

-- name: AppendAssignmentHistory :exec
INSERT INTO assignment_history (id, case_id, source_task_id, previous_assignee, assigned_assignee, assigned_at)
VALUES (sqlc.arg(id), sqlc.arg(case_id), sqlc.arg(task_id), NULLIF(sqlc.arg(previous_assignee)::text, ''),
        sqlc.arg(assigned_assignee), clock_timestamp());

-- name: AssignmentStats :many
SELECT COALESCE(NULLIF(current_assignee, ''), '')::text AS assignee, count(*)::bigint AS total
FROM collection_case WHERE scope_key = $1 GROUP BY COALESCE(NULLIF(current_assignee, ''), '');

-- name: CasesAssignedToday :one
SELECT count(DISTINCT h.case_id)::bigint FROM assignment_history h
JOIN collection_case c ON c.id = h.case_id
WHERE c.scope_key = $1 AND h.assigned_at >= date_trunc('day', now(), 'Asia/Shanghai')
  AND h.assigned_at < date_trunc('day', now(), 'Asia/Shanghai') + interval '24 hours';

-- name: ListAssignmentTasks :many
SELECT t.id,t.mode,t.actor,t.executed_at,(SELECT count(*)::bigint FROM assignment_history h
    JOIN collection_case c ON c.id=h.case_id WHERE h.source_task_id=t.id AND c.scope_key=t.scope_key) AS total
FROM case_assignment_task t
WHERE t.scope_key = sqlc.arg(scope_key) AND
    (sqlc.arg(keyword)::text = '' OR strpos(lower(t.id), lower(sqlc.arg(keyword))) > 0 OR EXISTS (
        SELECT 1 FROM assignment_history h JOIN collection_case c ON c.id=h.case_id
        WHERE h.source_task_id=t.id AND c.scope_key=t.scope_key AND (
            strpos(lower(c.case_serial), lower(sqlc.arg(keyword))) > 0 OR
            strpos(lower(c.source_case_id), lower(sqlc.arg(keyword))) > 0)))
ORDER BY t.executed_at DESC,t.id DESC LIMIT 13 OFFSET sqlc.arg(start_at);

-- name: AssignmentTaskDetails :many
SELECT h.case_id,c.source_case_id,c.case_serial,COALESCE(c.current_assignee,'')::text AS current_assignee,
       COALESCE(h.previous_assignee,'')::text AS previous_assignee,h.assigned_assignee,h.assigned_at
FROM assignment_history h JOIN collection_case c ON c.id=h.case_id
WHERE c.scope_key=sqlc.arg(scope_key) AND h.source_task_id=sqlc.arg(task_id)
ORDER BY h.assigned_at,h.id LIMIT 101 OFFSET sqlc.arg(start_at);
