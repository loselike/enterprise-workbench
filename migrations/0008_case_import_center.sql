BEGIN;

CREATE TABLE case_import_job (
    id text PRIMARY KEY,
    scope_key text NOT NULL,
    actor text NOT NULL,
    filename text NOT NULL,
    parent_id text REFERENCES case_import_job(id),
    batch_id text REFERENCES import_batch(id),
    created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    finished_at timestamptz,
    total integer NOT NULL CHECK (total > 0),
    succeeded integer NOT NULL DEFAULT 0 CHECK (succeeded BETWEEN 0 AND total)
);

CREATE TABLE case_import_item (
    job_id text NOT NULL REFERENCES case_import_job(id),
    line integer NOT NULL CHECK (line >= 2),
    source_id text NOT NULL,
    serial text NOT NULL,
    error text NOT NULL,
    retry_job_id text REFERENCES case_import_job(id),
    PRIMARY KEY (job_id, line)
);

CREATE INDEX case_import_job_history_idx ON case_import_job(scope_key, finished_at DESC, id)
    WHERE finished_at IS NOT NULL;

INSERT INTO case_import_job (id, scope_key, actor, filename, batch_id, total, succeeded, created_at, finished_at)
SELECT b.id, c.scope_key, a.actor, '', b.id, count(*), count(*), a.created_at, a.created_at
FROM import_batch b JOIN collection_case c ON c.batch_id = b.id
JOIN LATERAL (
    SELECT actor, created_at FROM pilot_audit
    WHERE department = c.scope_key AND action = 'case_import' AND target = b.id ORDER BY id DESC LIMIT 1
) a ON true
WHERE b.source_system = 'PILOT'
GROUP BY b.id, c.scope_key, a.actor, a.created_at
ON CONFLICT (id) DO NOTHING;

COMMIT;
