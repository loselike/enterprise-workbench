BEGIN;

CREATE TABLE workbench_performance_snapshot (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    department text NOT NULL REFERENCES workbench_department(id),
    data_month date NOT NULL CHECK (extract(day FROM data_month) = 1),
    filename text NOT NULL CHECK (length(filename) BETWEEN 1 AND 200),
    content_digest text NOT NULL CHECK (content_digest ~ '^[0-9a-f]{64}$'),
    row_count integer NOT NULL CHECK (row_count BETWEEN 1 AND 1000),
    imported_by text NOT NULL,
    imported_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    UNIQUE (department, data_month)
);

COMMIT;
