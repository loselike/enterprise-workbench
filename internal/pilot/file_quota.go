package pilot

import (
	"context"
	"fmt"
	"net/http"
	"strconv"

	"github.com/jackc/pgx/v5"

	"workbench.local/workbench/internal/cases"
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

type departmentFileSpace struct {
	Active   int64 `json:"active"`
	Trash    int64 `json:"trash"`
	Versions int64 `json:"versions"`
}

func (s service) fileQuotaLimit() int64 {
	if limit := s.filesConfig.departmentFileBytes; limit > 0 {
		return limit
	}
	return defaultDepartmentFileBytes
}

func (s service) chatQuotaLimit() int64 {
	if limit := s.filesConfig.departmentChatBytes; limit > 0 {
		return limit
	}
	return defaultDepartmentChatBytes
}

func fileSpaceUsage(ctx context.Context, tx pgx.Tx, department string) (departmentFileSpace, error) {
	var usage departmentFileSpace
	err := tx.QueryRow(ctx, `SELECT
	    COALESCE(sum(COALESCE(object_size,octet_length(contents),0)) FILTER (WHERE deleted_at IS NULL),0),
	    COALESCE(sum(COALESCE(object_size,octet_length(contents),0)) FILTER (WHERE deleted_at IS NOT NULL),0),
	    COALESCE((SELECT sum(COALESCE(v.object_size,octet_length(v.contents),0))
	        FROM pilot_file_version v JOIN pilot_file f ON f.id=v.file_id WHERE f.department=$1),0)
	    FROM pilot_file WHERE department=$1 AND kind='file'`, department).Scan(&usage.Active, &usage.Trash, &usage.Versions)
	return usage, err
}

func chatSpaceUsage(ctx context.Context, tx pgx.Tx, department string) (int64, error) {
	var used int64
	err := tx.QueryRow(ctx, `SELECT
	    COALESCE((SELECT sum(COALESCE(object_size,octet_length(contents)))
	      FROM pilot_chat_attachment WHERE quota_department=$1),0)
	    + COALESCE((SELECT sum(COALESCE(a.object_size,octet_length(a.contents)))
	      FROM pilot_chat_attachment a JOIN pilot_message m ON m.id=a.message_id
	      LEFT JOIN pilot_directory_person p ON p.name=m.sender
	      WHERE a.quota_department IS NULL AND COALESCE(p.department,m.department)=$1),0)`, department).Scan(&used)
	return used, err
}

func (s service) checkDepartmentFileQuota(ctx context.Context, tx pgx.Tx, department string, added int64) error {
	if added == 0 {
		return nil
	}
	// The caller holds storageLock. Trash and saved versions still occupy storage.
	usage, err := fileSpaceUsage(ctx, tx, department)
	if err != nil {
		return err
	}
	if added > s.fileQuotaLimit()-usage.Active-usage.Trash-usage.Versions {
		return errQuota
	}
	return nil
}

func (s service) checkDepartmentChatQuota(ctx context.Context, tx pgx.Tx, department string, added int64) error {
	if _, err := tx.Exec(ctx, "SELECT pg_advisory_xact_lock(18148001, hashtext($1))", department); err != nil {
		return err
	}
	used, err := chatSpaceUsage(ctx, tx, department)
	if err != nil {
		return err
	}
	if added > s.chatQuotaLimit()-used {
		return errQuota
	}
	return nil
}

func (s service) departmentStorageQuota(w http.ResponseWriter, req *http.Request, user cases.Identity) {
	ctx := req.Context()
	var files departmentFileSpace
	var chatUsed int64
	err := pgx.BeginTxFunc(ctx, s.db, pgx.TxOptions{IsoLevel: pgx.RepeatableRead, AccessMode: pgx.ReadOnly}, func(tx pgx.Tx) error {
		var err error
		if files, err = fileSpaceUsage(ctx, tx, user.Department); err != nil {
			return err
		}
		chatUsed, err = chatSpaceUsage(ctx, tx, user.Department)
		return err
	})
	if err != nil {
		unavailable(w, "read department storage quota")
		return
	}
	reply(w, http.StatusOK, map[string]any{
		"fileLimit": s.fileQuotaLimit(), "fileUsed": files.Active + files.Trash + files.Versions,
		"files": files, "chatLimit": s.chatQuotaLimit(), "chatUsed": chatUsed,
	})
}
