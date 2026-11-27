-- name: PasswordByUsername :one
SELECT p.code, p.name, p.department, p.account_enabled, w.salt, w.digest, w.must_change_password,
    (w.must_change_password AND w.changed_at <= now() - interval '24 hours') AS temporary_password_expired
FROM workbench_password w JOIN pilot_directory_person p ON p.code = w.account_code
WHERE w.username = $1;

-- name: LockPassword :one
SELECT digest FROM workbench_password WHERE account_code = $1 FOR SHARE;

-- name: SavePassword :exec
INSERT INTO workbench_password (account_code, username, salt, digest, must_change_password)
VALUES ($1, $2, $3, $4, false)
ON CONFLICT (account_code) DO UPDATE
SET username = EXCLUDED.username, salt = EXCLUDED.salt, digest = EXCLUDED.digest, must_change_password = EXCLUDED.must_change_password, changed_at = clock_timestamp();

-- name: CountAuthAttempt :one
INSERT INTO workbench_auth_rate(bucket, attempts, expires_at)
VALUES (sqlc.arg(bucket), 1, sqlc.arg(expires_at))
ON CONFLICT (bucket) DO UPDATE SET
    attempts = CASE WHEN workbench_auth_rate.expires_at <= now() THEN 1 ELSE workbench_auth_rate.attempts + 1 END,
    expires_at = CASE WHEN workbench_auth_rate.expires_at <= now() THEN EXCLUDED.expires_at ELSE workbench_auth_rate.expires_at END
RETURNING attempts;

-- name: ClearExpiredCaptcha :exec
DELETE FROM workbench_captcha WHERE expires_at <= now();

-- name: ClearExpiredAuthRate :exec
DELETE FROM workbench_auth_rate WHERE expires_at <= now();

-- name: StoreCaptcha :exec
INSERT INTO workbench_captcha(id, answer, client_key, expires_at) VALUES ($1, $2, $3, $4);

-- name: ConsumeCaptcha :one
DELETE FROM workbench_captcha WHERE id = $1 AND client_key = $2 AND expires_at > now() RETURNING answer;

-- name: InsertRegistration :exec
INSERT INTO workbench_registration (source_id, source_login, display_name, proposed_department, job_title)
VALUES ($1, $2, $3, $4, $5)
ON CONFLICT (source_id) DO UPDATE SET source_login=EXCLUDED.source_login, display_name=EXCLUDED.display_name,
    proposed_department=EXCLUDED.proposed_department, job_title=EXCLUDED.job_title
WHERE workbench_registration.provisioned_code IS NULL;

-- name: SaveOrganizationUnit :exec
INSERT INTO workbench_department(id, name, parent_id) VALUES ($1, $2, $3)
ON CONFLICT (id) DO NOTHING;

-- name: RegistrationForUpdate :one
SELECT source_login, display_name, proposed_department, job_title, provisioned_code
FROM workbench_registration WHERE source_id = $1 FOR UPDATE;

-- name: BindRegistration :exec
UPDATE workbench_registration SET provisioned_code=sqlc.arg(code) WHERE source_id=sqlc.arg(source_id);

-- name: CreateFormalDirectoryPerson :exec
INSERT INTO pilot_directory_person(code, name, department, job, extension, system_admin, audit_reader, chat_download)
VALUES (sqlc.arg(code), sqlc.arg(name), sqlc.arg(department), sqlc.arg(job), '', sqlc.arg(system_admin), sqlc.arg(audit_reader), false);

-- name: UpdateOwnPassword :execrows
UPDATE workbench_password SET salt=sqlc.arg(salt), digest=sqlc.arg(new_digest), must_change_password=false, changed_at=clock_timestamp()
WHERE account_code=sqlc.arg(account_code) AND digest=sqlc.arg(previous_digest);

-- name: PasswordByAccount :one
SELECT salt, digest FROM workbench_password WHERE account_code=$1;

-- name: ResetPassword :execrows
UPDATE workbench_password SET salt=$2, digest=$3, must_change_password=true, changed_at=clock_timestamp()
WHERE account_code=$1;

-- name: CreateDisabledRTXAccount :exec
INSERT INTO pilot_directory_person (code, name, department, job, extension, account_enabled, chat_download)
VALUES ($1, $2, $3, $4, '', false, false);

-- name: BindManagedRTXAccount :exec
UPDATE workbench_registration SET provisioned_code = sqlc.arg(code), managed_account = true
WHERE source_id = sqlc.arg(source_id);

-- name: SetRTXActivationProfile :exec
UPDATE pilot_directory_person SET name = sqlc.arg(name), department = sqlc.arg(department)
WHERE code = sqlc.arg(code);
