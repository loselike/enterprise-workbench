package pilot

import (
	"context"
	"fmt"
	"strconv"

	"github.com/jackc/pgx/v5"
)

const defaultDepartmentFileBytes int64 = 10 << 30
const defaultDepartmentChatBytes int64 = 2 << 30

func quotaSetting(value, variable string, fallback int64) (int64, error) {
	if value == "" {
		return fallback, nil
	}
	limit, err := strconv.ParseInt(value, 10, 64)
	if err != nil || limit <= 0 {
		return 0, fmt.Errorf("%s must be a positive byte count", variable)
	}
	return limit, nil
}

func (s service) checkDepartmentFileQuota(ctx context.Context, tx pgx.Tx, department string, added int64) error {
	if added == 0 {
		return nil
	}
	limit := s.filesConfig.departmentFileBytes
	if limit == 0 {
		limit = defaultDepartmentFileBytes
	}
	var used int64
	// The caller holds storageLock. Trash and saved versions still occupy storage.
	err := tx.QueryRow(ctx, `
		SELECT
		  COALESCE((SELECT sum(COALESCE(object_size, octet_length(contents), 0))
		    FROM pilot_file WHERE department=$1 AND kind='file'), 0)
		  + COALESCE((SELECT sum(COALESCE(v.object_size, octet_length(v.contents), 0))
		    FROM pilot_file_version v JOIN pilot_file f ON f.id=v.file_id WHERE f.department=$1), 0)`,
		department).Scan(&used)
	if err != nil {
		return err
	}
	if added > limit-used {
		return errQuota
	}
	return nil
}

func (s service) checkDepartmentChatQuota(ctx context.Context, tx pgx.Tx, department string, added int64) error {
	limit := s.filesConfig.departmentChatBytes
	if limit == 0 {
		limit = defaultDepartmentChatBytes
	}
	if _, err := tx.Exec(ctx, "SELECT pg_advisory_xact_lock(18148001, hashtext($1))", department); err != nil {
		return err
	}
	var used int64
	err := tx.QueryRow(ctx, `
		SELECT
		  COALESCE((SELECT sum(COALESCE(object_size, octet_length(contents)))
		    FROM pilot_chat_attachment WHERE quota_department=$1), 0)
		  + COALESCE((SELECT sum(COALESCE(a.object_size, octet_length(a.contents)))
		    FROM pilot_chat_attachment a JOIN pilot_message m ON m.id=a.message_id
		    LEFT JOIN pilot_directory_person p ON p.name=m.sender
		    WHERE a.quota_department IS NULL AND COALESCE(p.department, m.department)=$1), 0)`,
		department).Scan(&used)
	if err != nil {
		return err
	}
	if added > limit-used {
		return errQuota
	}
	return nil
}
