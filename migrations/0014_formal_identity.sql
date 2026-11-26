BEGIN;

CREATE TABLE workbench_department (
    id text PRIMARY KEY,
    name text NOT NULL,
    parent_id text REFERENCES workbench_department(id),
    CHECK (char_length(id) BETWEEN 1 AND 100),
    CHECK (parent_id IS NULL OR parent_id <> id)
);
INSERT INTO workbench_department(id, name) VALUES ('team-a', 'A 部门'), ('team-b', 'B 部门');
ALTER TABLE pilot_directory_person DROP CONSTRAINT pilot_directory_person_department_check;
ALTER TABLE pilot_directory_person ADD FOREIGN KEY (department) REFERENCES workbench_department(id);

CREATE TABLE workbench_registration (
    source_id text PRIMARY KEY,
    source_login text NOT NULL,
    display_name text,
    proposed_department text REFERENCES workbench_department(id),
    job_title text,
    provisioned_code text UNIQUE REFERENCES pilot_directory_person(code)
);

CREATE TABLE workbench_password (
    account_code text PRIMARY KEY REFERENCES pilot_directory_person(code) ON DELETE CASCADE,
    username text NOT NULL UNIQUE,
    salt bytea NOT NULL CHECK (octet_length(salt) = 16),
    digest bytea NOT NULL CHECK (octet_length(digest) = 32),
    must_change_password boolean NOT NULL DEFAULT true,
    changed_at timestamptz NOT NULL DEFAULT clock_timestamp()
);

ALTER TABLE pilot_browser_session ADD COLUMN formal boolean NOT NULL DEFAULT false;

CREATE TABLE workbench_captcha (
    id text PRIMARY KEY,
    answer bytea NOT NULL CHECK (octet_length(answer) = 32),
    client_key text NOT NULL,
    expires_at timestamptz NOT NULL
);
CREATE INDEX workbench_captcha_expiry_idx ON workbench_captcha(expires_at);

CREATE TABLE workbench_auth_rate (
    bucket text PRIMARY KEY,
    attempts integer NOT NULL CHECK (attempts > 0),
    expires_at timestamptz NOT NULL
);
CREATE INDEX workbench_auth_rate_expiry_idx ON workbench_auth_rate(expires_at);

COMMIT;
