BEGIN;

ALTER TABLE pilot_file ADD COLUMN space text NOT NULL DEFAULT 'department' CHECK (space IN ('personal','department'));
ALTER TABLE pilot_file ADD COLUMN kind text NOT NULL DEFAULT 'file' CHECK (kind IN ('file','folder'));
ALTER TABLE pilot_file ADD COLUMN parent_id uuid REFERENCES pilot_file(id);
ALTER TABLE pilot_file ADD COLUMN modified_at timestamptz;
ALTER TABLE pilot_file ADD COLUMN modified_by text;
ALTER TABLE pilot_file ADD COLUMN deleted_at timestamptz;
ALTER TABLE pilot_file ADD COLUMN trash_root uuid REFERENCES pilot_file(id);
UPDATE pilot_file SET modified_at=created_at, modified_by=uploaded_by;
ALTER TABLE pilot_file ALTER COLUMN modified_at SET DEFAULT clock_timestamp();
ALTER TABLE pilot_file ALTER COLUMN modified_at SET NOT NULL;
ALTER TABLE pilot_file ALTER COLUMN contents DROP NOT NULL;
ALTER TABLE pilot_file ADD CONSTRAINT pilot_file_kind_content CHECK (
    (kind='folder' AND contents IS NULL) OR (kind='file' AND contents IS NOT NULL));
CREATE INDEX pilot_file_parent_idx ON pilot_file(parent_id);
CREATE INDEX pilot_file_scope_idx ON pilot_file(department,space,deleted_at);

CREATE TABLE pilot_file_share (
    file_id uuid NOT NULL REFERENCES pilot_file(id) ON DELETE CASCADE,
    member text NOT NULL REFERENCES pilot_directory_person(name),
    PRIMARY KEY (file_id,member)
);
CREATE TABLE pilot_file_favorite (
    file_id uuid NOT NULL REFERENCES pilot_file(id) ON DELETE CASCADE,
    member text NOT NULL,
    PRIMARY KEY (file_id,member)
);
CREATE TABLE pilot_file_visit (
    file_id uuid NOT NULL REFERENCES pilot_file(id) ON DELETE CASCADE,
    member text NOT NULL,
    touched_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    PRIMARY KEY (file_id,member)
);

COMMIT;
