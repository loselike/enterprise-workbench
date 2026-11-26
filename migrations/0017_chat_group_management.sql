BEGIN;

ALTER TABLE pilot_directory_person ADD COLUMN chat_cross_department boolean NOT NULL DEFAULT false;

ALTER TABLE pilot_chat_group
    ADD COLUMN cross_department boolean NOT NULL DEFAULT false,
    ADD COLUMN display_title text NOT NULL DEFAULT '',
    ADD COLUMN announcement text NOT NULL DEFAULT '',
    ADD COLUMN announcement_author text NOT NULL DEFAULT '',
    ADD COLUMN announcement_at timestamptz,
    ADD COLUMN members_invite boolean NOT NULL DEFAULT false;

CREATE TABLE pilot_chat_group_member_policy (
    group_id uuid NOT NULL REFERENCES pilot_chat_group(id) ON DELETE CASCADE,
    person_code text NOT NULL REFERENCES pilot_directory_person(code) ON DELETE CASCADE,
    is_admin boolean NOT NULL DEFAULT false,
    removed boolean NOT NULL DEFAULT false,
    visible_after bigint NOT NULL DEFAULT 0 CHECK (visible_after >= 0),
    PRIMARY KEY (group_id, person_code),
    CHECK (NOT removed OR NOT is_admin)
);

CREATE VIEW workbench_chat_group_roster AS
SELECT g.id AS group_id, p.code, p.name, p.department,
       CASE WHEN g.created_by = p.code THEN 'owner'
            WHEN coalesce(policy.is_admin, false) THEN 'admin' ELSE 'member' END AS role,
       coalesce(policy.removed, false) AS removed,
       coalesce(policy.visible_after, 0) AS visible_after,
       w.account_code IS NOT NULL AS formal,
       p.account_enabled AND
         CASE WHEN g.rtx_source_id IS NOT NULL THEN w.account_code IS NOT NULL
              ELSE g.cross_department OR p.department = g.department END AS active
FROM (
    SELECT group_id, person_code AS code FROM pilot_chat_group_member
    UNION ALL
    SELECT g.id, r.provisioned_code
    FROM pilot_chat_group g
    JOIN workbench_rtx_group_member m ON m.source_group_id = g.rtx_source_id
    JOIN workbench_registration r ON r.source_id = m.source_user_id
    WHERE r.provisioned_code IS NOT NULL
) members
JOIN pilot_chat_group g ON g.id = members.group_id
JOIN pilot_directory_person p ON p.code = members.code
LEFT JOIN workbench_password w ON w.account_code = p.code
LEFT JOIN pilot_chat_group_member_policy policy ON policy.group_id = g.id AND policy.person_code = p.code;

CREATE OR REPLACE VIEW workbench_chat_group_member AS
SELECT group_id, code, name, department, visible_after, formal
FROM workbench_chat_group_roster WHERE active AND NOT removed;

COMMIT;
