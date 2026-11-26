BEGIN;

CREATE TABLE case_assignment_task (
    scope_key text NOT NULL,
    id text NOT NULL,
    mode text NOT NULL CHECK (mode IN ('manual', 'batch', 'roster', 'historical')),
    actor text NOT NULL,
    executed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    fingerprint text NOT NULL DEFAULT '',
    PRIMARY KEY (scope_key, id)
);

INSERT INTO case_assignment_task (scope_key, id, mode, actor, executed_at)
SELECT c.scope_key, h.source_task_id, CASE WHEN a.actor IS NULL THEN 'historical' ELSE 'manual' END,
       COALESCE(a.actor, ''), min(h.assigned_at)
FROM assignment_history h
JOIN collection_case c ON c.id = h.case_id
LEFT JOIN LATERAL (
    SELECT actor FROM pilot_audit
    WHERE department = c.scope_key AND target = h.source_task_id AND action = 'case_assign'
    ORDER BY created_at DESC LIMIT 1
) a ON true
GROUP BY c.scope_key, h.source_task_id, a.actor;

CREATE INDEX case_assignment_scope_time_idx ON case_assignment_task (scope_key, executed_at DESC, id);
CREATE INDEX assignment_history_task_idx ON assignment_history (source_task_id, assigned_at, id);

COMMIT;
