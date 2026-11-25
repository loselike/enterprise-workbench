BEGIN;

CREATE TABLE pilot_directory_person (
    code text PRIMARY KEY,
    name text NOT NULL UNIQUE,
    department text NOT NULL CHECK (department IN ('team-a', 'team-b')),
    job text NOT NULL,
    extension text NOT NULL,
    supervisor boolean NOT NULL DEFAULT false,
    communication_admin boolean NOT NULL DEFAULT false,
    last_seen timestamptz
);

INSERT INTO pilot_directory_person (code, name, department, job, extension, supervisor, communication_admin) VALUES
    ('E001', '演示员工 A1', 'team-a', '部门主管', '6101', true, true),
    ('E002', '演示员工 A2', 'team-a', '案件专员', '6102', false, false),
    ('E003', '演示员工 B1', 'team-b', '业务专员', '6201', false, false);

CREATE TABLE pilot_communication_rule (
    kind text PRIMARY KEY CHECK (kind IN ('same', 'lead', 'specified')),
    enabled boolean NOT NULL,
    mask integer NOT NULL CHECK (mask BETWEEN 0 AND 15),
    from_department text NOT NULL DEFAULT '',
    to_department text NOT NULL DEFAULT '',
    CHECK (kind <> 'same' OR mask IN (0,5,10,15)),
    CHECK ((kind <> 'specified' AND from_department = '' AND to_department = '') OR
           (kind = 'specified' AND from_department IN ('team-a','team-b') AND
           to_department IN ('team-a','team-b') AND from_department <> to_department))
);

INSERT INTO pilot_communication_rule (kind, enabled, mask, from_department, to_department) VALUES
    ('same', true, 15, '', ''),
    ('lead', true, 11, '', ''),
    ('specified', false, 3, 'team-a', 'team-b');

CREATE TABLE pilot_person_communication (
    first_code text NOT NULL REFERENCES pilot_directory_person(code),
    second_code text NOT NULL REFERENCES pilot_directory_person(code),
    mask integer NOT NULL CHECK (mask BETWEEN 0 AND 15),
    CHECK (first_code < second_code),
    PRIMARY KEY (first_code, second_code)
);

UPDATE pilot_chat_read SET department='direct:' || department
WHERE thread_key='direct' AND department IN ('team-a','team-b');

ALTER TABLE pilot_message ADD COLUMN reply_to bigint REFERENCES pilot_message(id);

COMMIT;
