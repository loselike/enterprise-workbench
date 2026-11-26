BEGIN;

ALTER TABLE pilot_directory_person
    ADD COLUMN chat_preview boolean NOT NULL DEFAULT true,
    ADD COLUMN chat_download boolean NOT NULL DEFAULT true,
    ADD COLUMN chat_watermark boolean NOT NULL DEFAULT false,
    ADD COLUMN chat_create_group boolean NOT NULL DEFAULT false;

CREATE TABLE pilot_chat_group (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    department text NOT NULL,
    title text NOT NULL CHECK (char_length(title) BETWEEN 1 AND 60),
    created_by text NOT NULL REFERENCES pilot_directory_person (code),
    created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE pilot_chat_group_member (
    group_id uuid NOT NULL REFERENCES pilot_chat_group (id) ON DELETE CASCADE,
    person_code text NOT NULL REFERENCES pilot_directory_person (code),
    PRIMARY KEY (group_id, person_code)
);
CREATE INDEX pilot_chat_group_member_person_idx ON pilot_chat_group_member (person_code, group_id);

COMMIT;
