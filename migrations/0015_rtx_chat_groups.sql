BEGIN;

ALTER TABLE pilot_chat_group
    ALTER COLUMN department DROP NOT NULL,
    ALTER COLUMN created_by DROP NOT NULL,
    ADD COLUMN rtx_source_id text UNIQUE,
    ADD CONSTRAINT pilot_chat_group_origin_check CHECK (
        (rtx_source_id IS NULL AND department IS NOT NULL AND created_by IS NOT NULL)
        OR (rtx_source_id IS NOT NULL AND rtx_source_id ~ '^[1-9][0-9]{0,31}$' AND department IS NULL AND created_by IS NULL)
    );

CREATE TABLE workbench_rtx_group_member (
    source_group_id text NOT NULL REFERENCES pilot_chat_group(rtx_source_id) ON DELETE CASCADE,
    source_user_id text NOT NULL REFERENCES workbench_registration(source_id),
    PRIMARY KEY (source_group_id, source_user_id)
);
CREATE INDEX workbench_rtx_group_member_user_idx ON workbench_rtx_group_member (source_user_id, source_group_id);

CREATE VIEW workbench_chat_group_member AS
SELECT m.group_id, p.code, p.name, p.department
FROM pilot_chat_group_member m
JOIN pilot_chat_group g ON g.id = m.group_id AND g.rtx_source_id IS NULL
JOIN pilot_directory_person p ON p.code = m.person_code AND p.department = g.department AND p.account_enabled
UNION ALL
SELECT g.id, p.code, p.name, p.department
FROM workbench_rtx_group_member m
JOIN pilot_chat_group g ON g.rtx_source_id = m.source_group_id
JOIN workbench_registration r ON r.source_id = m.source_user_id
JOIN workbench_password w ON w.account_code = r.provisioned_code
JOIN pilot_directory_person p ON p.code = w.account_code AND p.account_enabled;

COMMIT;
