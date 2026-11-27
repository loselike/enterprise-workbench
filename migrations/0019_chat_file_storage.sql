BEGIN;

ALTER TABLE pilot_chat_attachment ALTER COLUMN contents DROP NOT NULL;
ALTER TABLE pilot_chat_attachment ADD COLUMN object_key text, ADD COLUMN object_size integer;
ALTER TABLE pilot_chat_attachment ADD CONSTRAINT pilot_chat_attachment_source CHECK (
    (contents IS NOT NULL AND object_key IS NULL AND object_size IS NULL)
    OR (contents IS NULL AND object_key IS NOT NULL AND object_size IS NOT NULL AND object_size BETWEEN 1 AND 5242880)
);

COMMIT;
