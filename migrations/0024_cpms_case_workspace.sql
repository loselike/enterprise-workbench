BEGIN;

CREATE INDEX cpms_import_active_source_case
    ON cpms_import_line (source_case_id, file_id, line_number)
    WHERE problem = '' AND withdrawn_at IS NULL;

CREATE VIEW cpms_active_import_row AS
SELECT f.department AS scope_key, f.kind, f.id AS file_id, f.imported_at,
    l.line_number, l.source_case_id, l.batch_number, l.cells
FROM cpms_import_file f
JOIN cpms_import_line l ON l.file_id = f.id
WHERE f.withdrawn_at IS NULL AND l.withdrawn_at IS NULL AND l.problem = '';

CREATE VIEW case_workspace_record AS
SELECT c.scope_key, c.id, c.source_case_id, c.case_serial, c.source_system,
    b.source_batch_code, c.current_assignee, false AS imported
FROM collection_case c
JOIN import_batch b ON b.id = c.batch_id
UNION ALL
SELECT scope_key, 'cpms-' || file_id::text || '-' || line_number::text,
    source_case_id, COALESCE(cells->>6, ''), 'CPMS', batch_number, NULL::text, true
FROM cpms_active_import_row
WHERE kind = 'assignment';

COMMIT;
