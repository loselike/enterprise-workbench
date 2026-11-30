BEGIN;

CREATE TABLE workbench_chat_pin (
    person_code text NOT NULL REFERENCES pilot_directory_person(code) ON DELETE CASCADE,
    scope_key text NOT NULL,
    thread_kind text NOT NULL CHECK (thread_kind IN ('direct', 'department', 'group', 'system')),
    pinned_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    PRIMARY KEY (person_code, scope_key, thread_kind)
);

COMMIT;
