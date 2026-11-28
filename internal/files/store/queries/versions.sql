-- name: LockCurrentFile :one
SELECT version_no FROM pilot_file WHERE id = sqlc.arg(file_id) FOR UPDATE;

-- name: ReadArchivedFile :one
SELECT contents, COALESCE(object_key,'') AS object_key, COALESCE(object_size,0)::bigint AS object_size FROM pilot_file_version
WHERE file_id = sqlc.arg(file_id) AND version_no = sqlc.arg(version_no);

-- name: ArchiveCurrentFile :exec
INSERT INTO pilot_file_version (file_id, version_no, contents, author, created_at, object_key, object_size)
SELECT id, version_no, contents, COALESCE(modified_by,uploaded_by), modified_at, object_key, object_size
FROM pilot_file WHERE id = sqlc.arg(file_id);

-- name: AdvanceFileVersion :exec
UPDATE pilot_file
SET contents = sqlc.narg(contents), object_key = NULLIF(sqlc.arg(object_key)::text,''),
    object_size = NULLIF(sqlc.arg(object_size)::bigint,0), version_no = version_no + 1,
    modified_by = sqlc.arg(author), modified_at = clock_timestamp()
WHERE id = sqlc.arg(file_id);
