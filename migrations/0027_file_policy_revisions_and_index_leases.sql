BEGIN;

ALTER TABLE pilot_file ADD COLUMN access_revision uuid;
ALTER TABLE pilot_audit ADD COLUMN file_access_change jsonb;
ALTER TABLE pilot_file_search_text ADD COLUMN lease_token uuid, ADD COLUMN lease_until timestamptz, ADD COLUMN extraction_status text;

COMMIT;
