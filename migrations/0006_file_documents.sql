BEGIN;

ALTER TABLE pilot_file ADD COLUMN version_no integer NOT NULL DEFAULT 1;
ALTER TABLE pilot_audit ADD COLUMN source_ip inet;
ALTER TABLE pilot_audit ADD COLUMN result text NOT NULL DEFAULT 'success';

CREATE TABLE pilot_file_policy (
    file_id uuid PRIMARY KEY REFERENCES pilot_file(id) ON DELETE CASCADE,
    allow_download boolean NOT NULL,
    allow_print boolean NOT NULL,
    watermark boolean NOT NULL
);

CREATE TABLE pilot_file_grant (
    file_id uuid NOT NULL REFERENCES pilot_file_policy(file_id) ON DELETE CASCADE,
    subject_type text NOT NULL CHECK (subject_type IN ('person','department')),
    subject text NOT NULL,
    level text NOT NULL CHECK (level IN ('edit','read','deny')),
    PRIMARY KEY (file_id, subject_type, subject)
);

CREATE TABLE pilot_file_version (
    file_id uuid NOT NULL REFERENCES pilot_file(id) ON DELETE CASCADE,
    version_no integer NOT NULL,
    contents bytea NOT NULL,
    author text NOT NULL,
    created_at timestamptz NOT NULL,
    PRIMARY KEY (file_id, version_no)
);

CREATE FUNCTION pilot_file_access(node uuid, dept text, actor text)
RETURNS TABLE (level text, allow_download boolean, allow_print boolean, watermark boolean, policy_id uuid)
LANGUAGE sql STABLE AS $$
    WITH RECURSIVE ancestors AS (
        SELECT id, parent_id, uploaded_by, space, deleted_at, kind, name, 0 AS depth
        FROM pilot_file WHERE id=node AND department=dept
        UNION ALL
        SELECT f.id, f.parent_id, f.uploaded_by, f.space, f.deleted_at, f.kind, f.name, a.depth+1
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
