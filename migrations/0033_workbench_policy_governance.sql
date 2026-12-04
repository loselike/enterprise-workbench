BEGIN;

ALTER TABLE pilot_directory_person ADD COLUMN business_permissions text[] NOT NULL DEFAULT '{}';
ALTER TABLE pilot_directory_person ADD CONSTRAINT workbench_business_permissions_check
    CHECK (business_permissions <@ ARRAY['caseImport','caseAssign','caseReassign','cpmsImport',
        'cpmsWithdraw','performanceDetail','performanceExport']::text[]);

-- Keep previous explicit settlement grants usable while making the capabilities separately assignable.
UPDATE pilot_directory_person
SET business_permissions = ARRAY['cpmsImport', 'cpmsWithdraw', 'performanceDetail', 'performanceExport'],
    account_revision = account_revision + 1
WHERE performance_settlement_admin;

ALTER TABLE pilot_communication_rule ADD COLUMN scope_department text NOT NULL DEFAULT '';
ALTER TABLE pilot_communication_rule DROP CONSTRAINT pilot_communication_rule_pkey;
ALTER TABLE pilot_communication_rule ADD PRIMARY KEY (kind, scope_department, from_department, to_department);
ALTER TABLE pilot_communication_rule ADD CONSTRAINT communication_rule_specified_scope
    CHECK (kind <> 'specified' OR scope_department = '');
UPDATE pilot_communication_rule SET from_department=to_department,to_department=from_department,
    mask=((mask & 3) << 2) | (mask >> 2)
WHERE kind='specified' AND from_department > to_department;
ALTER TABLE pilot_communication_rule ADD CONSTRAINT communication_rule_canonical_pair
    CHECK (kind <> 'specified' OR from_department < to_department);
ALTER TABLE pilot_audit ADD COLUMN communication_rule_change jsonb;

ALTER TABLE pilot_file ADD COLUMN owner_code text REFERENCES pilot_directory_person(code);
CREATE INDEX pilot_file_owner_department ON pilot_file(department, owner_code) WHERE space='department';

ALTER TABLE pilot_audit ADD COLUMN file_owner_change jsonb;
CREATE FUNCTION pilot_file_owner_name(code text, original text) RETURNS text LANGUAGE sql STABLE AS $$
    SELECT COALESCE((SELECT name FROM pilot_directory_person WHERE pilot_directory_person.code=$1), $2)
$$;

CREATE OR REPLACE FUNCTION pilot_file_access(node uuid, dept text, actor text)
RETURNS TABLE (level text, allow_download boolean, allow_print boolean, watermark boolean, policy_id uuid)
LANGUAGE sql STABLE AS $$
    WITH RECURSIVE ancestors AS (
        SELECT id, parent_id, pilot_file_owner_name(owner_code,uploaded_by) AS uploaded_by, space, deleted_at, kind, name, 0 AS depth
        FROM pilot_file WHERE id=node AND department=dept
        UNION ALL
        SELECT f.id, f.parent_id, pilot_file_owner_name(f.owner_code,f.uploaded_by), f.space, f.deleted_at, f.kind, f.name, a.depth+1
        FROM pilot_file f JOIN ancestors a ON a.parent_id=f.id WHERE f.department=dept
    ), effective_policy AS (
        SELECT p.*, a.uploaded_by FROM ancestors a JOIN pilot_file_policy p ON a.id=p.file_id
        ORDER BY a.depth LIMIT 1
    )
    SELECT CASE
        WHEN a.deleted_at IS NOT NULL THEN CASE WHEN a.uploaded_by=actor THEN 'edit' ELSE 'deny' END
        WHEN p.uploaded_by=actor THEN 'edit'
        WHEN p.file_id IS NOT NULL THEN COALESCE(
            (SELECT g.level FROM pilot_file_grant g JOIN pilot_directory_person person ON g.subject=person.code
             WHERE g.file_id=p.file_id AND g.subject_type='person' AND person.name=actor AND person.department=dept),
            (SELECT g.level FROM pilot_file_grant g
             WHERE g.file_id=p.file_id AND g.subject_type='department' AND g.subject=dept),
            'deny')
        WHEN a.uploaded_by=actor THEN 'edit'
        WHEN a.space='department' OR EXISTS (
            SELECT 1 FROM pilot_file_share s WHERE s.file_id=a.id AND s.member=actor
        ) THEN 'read'
        ELSE 'deny'
    END, COALESCE(p.allow_download,true), COALESCE(p.allow_print,true), COALESCE(p.watermark,false) AND (a.kind='folder' OR lower(a.name) LIKE '%.pdf'), p.file_id
    FROM ancestors a LEFT JOIN effective_policy p ON true WHERE a.depth=0
$$;

COMMIT;
