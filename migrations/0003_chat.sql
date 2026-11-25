BEGIN;

ALTER TABLE pilot_message
    ADD COLUMN thread_key text NOT NULL DEFAULT 'department',
    ADD COLUMN mentions text[] NOT NULL DEFAULT '{}';
ALTER TABLE pilot_message DROP CONSTRAINT pilot_message_body_check;
ALTER TABLE pilot_message ADD CONSTRAINT pilot_message_body_check CHECK (char_length(body) <= 1000);
CREATE INDEX pilot_message_thread_idx ON pilot_message (department, thread_key, id DESC);

CREATE TABLE pilot_chat_read (
    department text NOT NULL,
    thread_key text NOT NULL,
    member text NOT NULL,
    through_id bigint NOT NULL REFERENCES pilot_message (id),
    PRIMARY KEY (department, thread_key, member)
);

CREATE TABLE pilot_chat_attachment (
    message_id bigint PRIMARY KEY REFERENCES pilot_message (id) ON DELETE CASCADE,
    name text NOT NULL,
    media_type text NOT NULL,
    contents bytea NOT NULL CHECK (octet_length(contents) BETWEEN 1 AND 5242880)
);

COMMIT;
