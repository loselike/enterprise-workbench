BEGIN;

CREATE TABLE import_batch (
    id text PRIMARY KEY,
    source_system text NOT NULL,
    source_batch_code text NOT NULL,
    UNIQUE (id, source_system)
);

CREATE TABLE collection_case (
    id text PRIMARY KEY,
    batch_id text NOT NULL,
    source_system text NOT NULL,
    source_case_id text NOT NULL,
    case_serial text NOT NULL,
    scope_key text NOT NULL,
    current_assignee text,
    FOREIGN KEY (batch_id, source_system) REFERENCES import_batch (id, source_system)
);

CREATE TABLE assignment_history (
    id text PRIMARY KEY,
    case_id text NOT NULL REFERENCES collection_case (id),
    source_task_id text NOT NULL,
    previous_assignee text,
    assigned_assignee text NOT NULL,
    assigned_at timestamptz NOT NULL
);

CREATE INDEX assignment_history_case_time_idx
    ON assignment_history (case_id, assigned_at, id);

COMMIT;
