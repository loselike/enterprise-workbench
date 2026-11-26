BEGIN;

ALTER TABLE pilot_directory_person
    ADD COLUMN account_enabled boolean NOT NULL DEFAULT true,
    ADD COLUMN account_revision integer NOT NULL DEFAULT 1 CHECK (account_revision > 0),
    ADD COLUMN system_admin boolean NOT NULL DEFAULT false,
    ADD COLUMN audit_reader boolean NOT NULL DEFAULT false;

UPDATE pilot_directory_person
SET system_admin = true, audit_reader = true
WHERE code = 'E001' AND department = 'team-a';

ALTER TABLE pilot_audit ADD COLUMN account_change jsonb;
CREATE INDEX pilot_audit_department_id_idx ON pilot_audit (department, id DESC);

CREATE TABLE pilot_login_event (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    department text NOT NULL DEFAULT '',
    actor text NOT NULL DEFAULT '',
    outcome text NOT NULL CHECK (outcome IN ('success','disabled','unknown')),
    source_ip inet,
    created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    CHECK (
        (outcome = 'unknown' AND department = '' AND actor = '' AND source_ip IS NULL)
        OR (outcome <> 'unknown' AND department <> '' AND actor <> '')
    )
);

CREATE INDEX pilot_login_department_time_idx ON pilot_login_event (department, created_at DESC, id DESC);
CREATE UNIQUE INDEX pilot_unknown_login_minute_idx ON pilot_login_event (created_at) WHERE department = '';

COMMIT;
