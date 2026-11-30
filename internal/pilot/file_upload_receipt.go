package pilot

import (
	"context"
	"errors"
	"net/http"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"

	"workbench.local/workbench/internal/cases"
)

var errFileUploadConflict = errors.New("upload request used for another file")

func fileUploadKey(w http.ResponseWriter, req *http.Request, required bool) (string, bool) {
	raw := req.URL.Query().Get("request")
	if raw == "" && !required {
		return "", true
	}
	var key pgtype.UUID
	if key.Scan(raw) != nil || !key.Valid {
		failure(w, http.StatusBadRequest, "文件上传标识无效")
		return "", false
	}
	return key.String(), true
}

type uploadReceipt struct {
	fileID, department, space, parent, name string
	digest                                  []byte
}

func findUploadReceipt(ctx context.Context, db policyReader, key string) (uploadReceipt, error) {
	rows, err := db.Query(ctx, `SELECT file_id::text, department, space, parent, name, digest
		FROM pilot_file_upload_request WHERE formal=$1 AND account_code=$2 AND request_id=$3::uuid`,
		formalIdentity(ctx), accountAccess(ctx).Code, key)
	if err != nil {
		return uploadReceipt{}, err
	}
	return pgx.CollectExactlyOneRow(rows, func(row pgx.CollectableRow) (uploadReceipt, error) {
		var receipt uploadReceipt
		err := row.Scan(&receipt.fileID, &receipt.department, &receipt.space, &receipt.parent, &receipt.name, &receipt.digest)
		return receipt, err
	})
}

func (r uploadReceipt) matches(department, space, parent, name string) bool {
	return r.department == department && r.space == space && r.parent == parent && r.name == name
}

func verifiedUploadReceipt(ctx context.Context, db policyReader, user cases.Identity, receipt uploadReceipt) error {
	if receipt.department != user.Department {
		return pgx.ErrNoRows
	}
	entry, err := pickFile(ctx, db, user, receipt.fileID)
	if err == nil && entry.Deleted {
		return pgx.ErrNoRows
	}
	return err
}

func (s service) fileCenterUploadReceipt(w http.ResponseWriter, req *http.Request, user cases.Identity) {
	key, ok := fileUploadKey(w, req, true)
	if !ok {
		return
	}
	w.Header().Set("Cache-Control", "no-store")
	ctx := req.Context()
	receipt, err := findUploadReceipt(ctx, s.db, key)
	if err == nil {
		err = verifiedUploadReceipt(ctx, s.db, user, receipt)
	}
	if err != nil {
		respondFileError(w, err, "find file upload receipt")
		return
	}
	reply(w, http.StatusOK, map[string]string{"id": receipt.fileID})
}
