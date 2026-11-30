BEGIN;

CREATE TABLE pilot_file_upload_request (
    formal boolean NOT NULL,
    account_code text NOT NULL,
    request_id uuid NOT NULL,
    file_id uuid NOT NULL UNIQUE REFERENCES pilot_file(id) ON DELETE CASCADE,
    department text NOT NULL,
    space text NOT NULL,
    parent text NOT NULL,
    name text NOT NULL,
    digest bytea NOT NULL CHECK (octet_length(digest)=32),
    PRIMARY KEY (formal, account_code, request_id)
);

ALTER TABLE pilot_chat_attachment ADD COLUMN quota_department text;
CREATE INDEX pilot_chat_attachment_quota_idx ON pilot_chat_attachment(quota_department)
    WHERE quota_department IS NOT NULL;

COMMIT;
