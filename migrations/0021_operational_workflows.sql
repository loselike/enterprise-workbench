BEGIN;

CREATE TABLE workbench_announcement (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    title text NOT NULL CHECK (length(title) BETWEEN 1 AND 120),
    body text NOT NULL CHECK (length(body) BETWEEN 1 AND 4000),
    publisher_code text NOT NULL,
    publisher_name text NOT NULL,
    published_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX workbench_announcement_recent ON workbench_announcement (published_at DESC, id DESC);

CREATE TABLE workbench_announcement_read (
    announcement_id uuid NOT NULL REFERENCES workbench_announcement(id) ON DELETE CASCADE,
    person_code text NOT NULL REFERENCES pilot_directory_person(code) ON DELETE CASCADE,
    read_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    PRIMARY KEY (announcement_id, person_code)
);

CREATE INDEX collection_case_my_work ON collection_case (scope_key, current_assignee, id);

COMMIT;
