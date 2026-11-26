-- name: ExistingImportSerials :many
SELECT case_serial FROM collection_case WHERE scope_key = sqlc.arg(scope_key)
    AND case_serial = ANY(sqlc.arg(serials)::text[]);

-- name: CreateImportJob :exec
INSERT INTO case_import_job (id, scope_key, actor, filename, parent_id, total)
VALUES (sqlc.arg(id),sqlc.arg(scope_key),sqlc.arg(actor),sqlc.arg(filename),NULLIF(sqlc.arg(parent_id)::text,''),sqlc.arg(total));

-- name: AddImportRow :exec
INSERT INTO case_import_item (job_id,line,source_id,serial,error)
VALUES (sqlc.arg(job_id),sqlc.arg(line),sqlc.arg(source_id),sqlc.arg(serial),sqlc.arg(error_text));

-- name: ReadImportJob :one
SELECT id,actor,filename,COALESCE(parent_id,'')::text AS parent_id,COALESCE(batch_id,'')::text AS batch_id,
       created_at,finished_at,total,succeeded FROM case_import_job
WHERE scope_key=sqlc.arg(scope_key) AND id=sqlc.arg(id) AND (finished_at IS NOT NULL OR actor=sqlc.arg(actor));

-- name: LockImportJob :one
SELECT id,actor,filename,COALESCE(parent_id,'')::text AS parent_id,COALESCE(batch_id,'')::text AS batch_id,
       created_at,finished_at,total,succeeded FROM case_import_job
WHERE scope_key=sqlc.arg(scope_key) AND id=sqlc.arg(id) AND (finished_at IS NOT NULL OR actor=sqlc.arg(actor)) FOR UPDATE;

-- name: ReadImportRows :many
SELECT line,source_id,serial,error,COALESCE(retry_job_id,'')::text AS retry_job_id FROM case_import_item
WHERE job_id=sqlc.arg(job_id) ORDER BY line;

-- name: MarkImportRowRetried :execrows
UPDATE case_import_item SET retry_job_id=sqlc.arg(retry_job_id)
WHERE job_id=sqlc.arg(job_id) AND line=sqlc.arg(line) AND error<>'' AND retry_job_id IS NULL;

-- name: MarkImportRowError :exec
UPDATE case_import_item SET error=sqlc.arg(error_text) WHERE job_id=sqlc.arg(job_id) AND line=sqlc.arg(line);

-- name: StartCaseImportBatch :exec
INSERT INTO import_batch (id, source_system, source_batch_code) VALUES ($1, 'PILOT', $1);

-- name: ImportNewCase :execrows
INSERT INTO collection_case (id,batch_id,source_system,source_case_id,case_serial,scope_key)
VALUES (sqlc.arg(id),sqlc.arg(batch_id),'PILOT',sqlc.arg(source_id),sqlc.arg(serial),sqlc.arg(scope_key))
ON CONFLICT (scope_key,case_serial) DO NOTHING;

-- name: RemoveEmptyImportBatch :exec
DELETE FROM import_batch WHERE id = $1;

-- name: FinishImportJob :exec
UPDATE case_import_job SET batch_id=NULLIF(sqlc.arg(batch_id)::text,''),succeeded=sqlc.arg(succeeded),finished_at=clock_timestamp()
WHERE id=sqlc.arg(id);

-- name: RecordLegacyImport :exec
INSERT INTO case_import_job (id,scope_key,actor,filename,batch_id,total,succeeded,finished_at)
VALUES (sqlc.arg(id),sqlc.arg(scope_key),sqlc.arg(actor),'',sqlc.arg(id),sqlc.arg(total),sqlc.arg(total),clock_timestamp());

-- name: ListImportJobs :many
SELECT id,actor,filename,COALESCE(parent_id,'')::text AS parent_id,COALESCE(batch_id,'')::text AS batch_id,
       created_at,finished_at,total,succeeded FROM case_import_job
WHERE scope_key=sqlc.arg(scope_key) AND finished_at IS NOT NULL AND
      (sqlc.arg(keyword)::text='' OR strpos(lower(filename),lower(sqlc.arg(keyword)))>0 OR
       strpos(lower(COALESCE(batch_id,'')),lower(sqlc.arg(keyword)))>0 OR
       strpos(lower(id),lower(sqlc.arg(keyword)))>0)
AND (sqlc.arg(status)::text = '' OR CASE
    WHEN succeeded = total THEN 'success'
    WHEN succeeded = 0 THEN 'failed'
    ELSE 'partial' END = sqlc.arg(status))
ORDER BY finished_at DESC,id DESC LIMIT 13 OFFSET sqlc.arg(start_at);
