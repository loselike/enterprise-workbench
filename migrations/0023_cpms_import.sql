BEGIN;

CREATE TABLE cpms_import_file (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    department text NOT NULL REFERENCES workbench_department(id),
    kind text NOT NULL CHECK (kind IN ('assignment', 'repayment')),
    filename text NOT NULL CHECK (length(filename) BETWEEN 1 AND 200),
    digest text NOT NULL CHECK (digest ~ '^[0-9a-f]{64}$'),
    total_count integer NOT NULL CHECK (total_count BETWEEN 1 AND 5000),
    success_count integer NOT NULL CHECK (success_count BETWEEN 0 AND total_count),
    imported_by text NOT NULL,
    imported_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    withdrawn_at timestamptz
);
CREATE UNIQUE INDEX cpms_import_active_file ON cpms_import_file (department, kind, digest) WHERE withdrawn_at IS NULL;
CREATE INDEX cpms_import_history ON cpms_import_file (department, kind, imported_at DESC, id DESC);

CREATE TABLE cpms_import_line (
    file_id uuid NOT NULL REFERENCES cpms_import_file(id),
    line_number integer NOT NULL CHECK (line_number >= 2),
    batch_number text NOT NULL,
    source_case_id text NOT NULL,
    cells jsonb NOT NULL CHECK (jsonb_typeof(cells) = 'array'),
    problem text NOT NULL DEFAULT '',
    withdrawn_at timestamptz,
    PRIMARY KEY (file_id, line_number)
);
CREATE INDEX cpms_import_batch ON cpms_import_line (file_id, batch_number);

COMMIT;
