BEGIN;

CREATE TABLE pilot_message (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    department text NOT NULL,
    sender text NOT NULL,
    body text NOT NULL CHECK (char_length(body) BETWEEN 1 AND 1000),
    created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX pilot_message_department_idx ON pilot_message (department, id DESC);

CREATE TABLE pilot_file (
    id uuid PRIMARY KEY,
    department text NOT NULL,
    name text NOT NULL,
    uploaded_by text NOT NULL,
    contents bytea NOT NULL CHECK (octet_length(contents) BETWEEN 1 AND 5242880),
    created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX pilot_file_department_idx ON pilot_file (department, created_at DESC);

CREATE TABLE pilot_audit (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    department text NOT NULL,
    actor text NOT NULL,
    action text NOT NULL,
    target text NOT NULL,
    created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);

CREATE TABLE pilot_performance_import (
    id text PRIMARY KEY,
    department text NOT NULL,
    data_month date NOT NULL,
    kind text NOT NULL CHECK (kind IN ('委案', '还款')),
    filename text NOT NULL,
    status text NOT NULL,
    total_count integer NOT NULL,
    success_count integer NOT NULL
);

CREATE TABLE pilot_performance_row (
    department text NOT NULL,
    data_month date NOT NULL,
    agent text NOT NULL,
    principal_cents bigint NOT NULL,
    recovered_cents bigint NOT NULL,
    recovery_bps integer NOT NULL,
    weight_score integer NOT NULL,
    commission_cents bigint NOT NULL,
    PRIMARY KEY (department, data_month, agent)
);

CREATE UNIQUE INDEX collection_case_scope_serial_idx
    ON collection_case (scope_key, case_serial);

COMMIT;
