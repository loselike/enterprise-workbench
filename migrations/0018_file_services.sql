BEGIN;

CREATE EXTENSION IF NOT EXISTS pg_trgm;

ALTER TABLE pilot_file ADD COLUMN object_key text, ADD COLUMN object_size bigint;
ALTER TABLE pilot_file DROP CONSTRAINT pilot_file_kind_content;
ALTER TABLE pilot_file ADD CONSTRAINT pilot_file_kind_content CHECK (
    (kind='folder' AND contents IS NULL AND object_key IS NULL AND object_size IS NULL)
    OR (kind='file' AND (
        (contents IS NOT NULL AND object_key IS NULL AND object_size IS NULL)
        OR (contents IS NULL AND object_key IS NOT NULL AND object_size IS NOT NULL AND object_size BETWEEN 1 AND 268435456)
    ))
);

ALTER TABLE pilot_file_version ALTER COLUMN contents DROP NOT NULL;
ALTER TABLE pilot_file_version ADD COLUMN object_key text, ADD COLUMN object_size bigint;
ALTER TABLE pilot_file_version ADD CONSTRAINT pilot_file_version_content CHECK (
    (contents IS NOT NULL AND object_key IS NULL AND object_size IS NULL)
    OR (contents IS NULL AND object_key IS NOT NULL AND object_size IS NOT NULL AND object_size BETWEEN 1 AND 268435456)
);

CREATE INDEX pilot_file_name_trgm ON pilot_file USING gin (lower(name) gin_trgm_ops) WHERE deleted_at IS NULL;

CREATE TABLE pilot_file_search_text (
    file_id uuid PRIMARY KEY REFERENCES pilot_file(id) ON DELETE CASCADE,
    version_no integer NOT NULL,
    body text,
    indexed_at timestamptz NOT NULL DEFAULT now(),
    retry_after timestamptz
);
CREATE INDEX pilot_file_body_trgm ON pilot_file_search_text USING gin (lower(body) gin_trgm_ops)
WHERE body IS NOT NULL;

CREATE TABLE pilot_pending_file_object (
    object_key text PRIMARY KEY,
    expires_at timestamptz NOT NULL
);

CREATE TABLE pilot_office_ticket (
    token_hash bytea PRIMARY KEY,
    session_hash bytea NOT NULL,
    file_id uuid NOT NULL REFERENCES pilot_file(id) ON DELETE CASCADE,
    version_no integer NOT NULL,
    expires_at timestamptz NOT NULL
);
CREATE INDEX pilot_office_ticket_expiry ON pilot_office_ticket(expires_at);

COMMIT;
