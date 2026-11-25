BEGIN;

INSERT INTO import_batch (id, source_system, source_batch_code) VALUES
    ('batch-a', 'CCDS', 'DEMO-BATCH-A'),
    ('batch-b', 'CCDS', 'DEMO-BATCH-B');

INSERT INTO collection_case
    (id, batch_id, source_system, source_case_id, case_serial, scope_key, current_assignee)
VALUES
    ('case-a', 'batch-a', 'CCDS', 'DEMO-CASE-A', 'DEMO-SERIAL-A', 'team-a', 'DEMO-AGENT-2'),
    ('case-b', 'batch-b', 'CCDS', 'DEMO-CASE-B', 'DEMO-SERIAL-B', 'team-b', NULL);

INSERT INTO assignment_history
    (id, case_id, source_task_id, previous_assignee, assigned_assignee, assigned_at)
VALUES
    ('assignment-a2', 'case-a', 'DEMO-TASK-2', 'DEMO-AGENT-1', 'DEMO-AGENT-2', '2026-11-24T10:00:00+08:00'),
    ('assignment-a1', 'case-a', 'DEMO-TASK-1', NULL, 'DEMO-AGENT-1', '2026-11-23T10:00:00+08:00');

COMMIT;
