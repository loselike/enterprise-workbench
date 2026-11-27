BEGIN;

ALTER TABLE pilot_communication_rule DROP CONSTRAINT pilot_communication_rule_check1;
ALTER TABLE pilot_communication_rule ADD CONSTRAINT pilot_communication_rule_departments_check
    CHECK ((kind <> 'specified' AND from_department = '' AND to_department = '') OR
           (kind = 'specified' AND from_department <> '' AND to_department <> '' AND from_department <> to_department));

ALTER TABLE pilot_message
    ADD COLUMN client_request_key text,
    ADD COLUMN client_request_digest bytea,
    ADD COLUMN client_request_sender text,
    ADD CONSTRAINT pilot_message_client_request_check CHECK (
        (client_request_key IS NULL AND client_request_digest IS NULL AND client_request_sender IS NULL) OR
        (client_request_key IS NOT NULL AND client_request_digest IS NOT NULL AND client_request_sender IS NOT NULL
         AND length(client_request_key) BETWEEN 1 AND 128 AND octet_length(client_request_digest) = 32));

CREATE UNIQUE INDEX pilot_message_client_request_unique
    ON pilot_message (department, thread_key, client_request_sender, client_request_key)
    WHERE client_request_key IS NOT NULL;

COMMIT;
