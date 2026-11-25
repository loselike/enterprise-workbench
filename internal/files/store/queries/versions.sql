-- name: LockCurrentPDF :one
SELECT version_no FROM pilot_file WHERE id = sqlc.arg(file_id) FOR UPDATE;

-- name: ReadArchivedPDF :one
SELECT contents FROM pilot_file_version
WHERE file_id = sqlc.arg(file_id) AND version_no = sqlc.arg(version_no);

-- name: ArchiveCurrentPDF :exec
INSERT INTO pilot_file_version (file_id, version_no, contents, author, created_at)
SELECT id, version_no, contents, COALESCE(modified_by,uploaded_by), modified_at
FROM pilot_file WHERE id = sqlc.arg(file_id);

-- name: AdvancePDFVersion :exec
UPDATE pilot_file
SET contents = sqlc.arg(contents), version_no = version_no + 1,
    modified_by = sqlc.arg(author), modified_at = clock_timestamp()
WHERE id = sqlc.arg(file_id);
