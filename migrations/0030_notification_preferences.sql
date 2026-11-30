BEGIN;

CREATE TABLE workbench_notification_preferences (
    person_code text PRIMARY KEY REFERENCES pilot_directory_person(code) ON DELETE CASCADE,
    banner boolean NOT NULL,
    desktop boolean NOT NULL,
    sound boolean NOT NULL,
    quiet_start text NOT NULL CHECK (quiet_start = '' OR quiet_start ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'),
    quiet_end text NOT NULL CHECK (quiet_end = '' OR quiet_end ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'),
    CHECK ((quiet_start = '' AND quiet_end = '') OR
           (quiet_start <> '' AND quiet_end <> '' AND quiet_start <> quiet_end))
);

CREATE TABLE workbench_chat_notification_mode (
    person_code text NOT NULL REFERENCES pilot_directory_person(code) ON DELETE CASCADE,
    scope_key text NOT NULL,
    thread_kind text NOT NULL CHECK (thread_kind IN ('direct', 'department', 'group')),
    mode text NOT NULL CHECK (mode IN ('all', 'mentions', 'mute')),
    PRIMARY KEY (person_code, scope_key, thread_kind)
);

ALTER TABLE pilot_chat_group_member_policy ADD COLUMN joined_at timestamptz;

CREATE TABLE workbench_group_announcement_seen (
    person_code text NOT NULL REFERENCES pilot_directory_person(code) ON DELETE CASCADE,
    group_id uuid NOT NULL REFERENCES pilot_chat_group(id) ON DELETE CASCADE,
    announcement_at timestamptz NOT NULL,
    PRIMARY KEY (person_code, group_id)
);

COMMIT;
