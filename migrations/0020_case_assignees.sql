BEGIN;
ALTER TABLE pilot_directory_person ADD COLUMN case_assignee boolean NOT NULL DEFAULT false;
COMMIT;
