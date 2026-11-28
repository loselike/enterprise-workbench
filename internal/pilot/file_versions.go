package pilot

import (
	"bytes"
	"context"
	"errors"
	"io"
	"net/http"
	"path"
	"strconv"
	"strings"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"

	"workbench.local/workbench/internal/authorization"
	"workbench.local/workbench/internal/cases"
	"workbench.local/workbench/internal/files/pdfdoc"
	"workbench.local/workbench/internal/files/store"
)

var (
	errUnsupportedPDF = errors.New("unsupported PDF")
	errVersionLimit   = errors.New("file version limit")
)

const maxFileVersions = 10

type documentVersion struct {
	Number    int       `json:"number"`
	Author    string    `json:"author"`
	CreatedAt time.Time `json:"createdAt"`
	Size      int       `json:"size"`
	Current   bool      `json:"current"`
}

func (s service) fileVersions(w http.ResponseWriter, req *http.Request, user cases.Identity) {
	id := chi.URLParam(req, "id")
	ctx := req.Context()
	var versions []documentVersion
	err := pgx.BeginFunc(ctx, s.db, func(tx pgx.Tx) error {
		entry, err := pickFile(ctx, tx, user, id)
		if err != nil {
			return err
		}
		if entry.Deleted || entry.Kind != "file" || !isPDFName(entry.Name) {
			return pgx.ErrNoRows
		}
		rows, err := tx.Query(ctx, `WITH allowed AS (
			SELECT f.* FROM pilot_file f `+fileCenterJoin+` WHERE `+fileCenterVisible+` AND f.id=$3::uuid AND f.deleted_at IS NULL
		) SELECT version_no, COALESCE(modified_by,uploaded_by), modified_at, COALESCE(object_size,octet_length(contents)), true
		FROM allowed UNION ALL
		SELECT v.version_no,v.author,v.created_at,COALESCE(v.object_size,octet_length(v.contents)),false
		FROM pilot_file_version v JOIN allowed a ON a.id=v.file_id ORDER BY 1 DESC`, user.Department, user.Name, id)
		if err == nil {
			versions, err = pgx.CollectRows(rows, pgx.RowToStructByPos[documentVersion])
		}
		return err
	})
	if err != nil {
		respondFileError(w, err, "list PDF versions")
		return
	}
	reply(w, http.StatusOK, versions)
}

func (s service) uploadFileVersion(w http.ResponseWriter, req *http.Request, user cases.Identity) {
	body, err := io.ReadAll(http.MaxBytesReader(w, req.Body, fileLimit))
	var tooLarge *http.MaxBytesError
	switch {
	case errors.As(err, &tooLarge):
		failure(w, http.StatusRequestEntityTooLarge, "单个文件限 5 MB")
	case err != nil || !bytes.HasPrefix(body, []byte("%PDF-")):
		respondFileError(w, errUnsupportedPDF, "read PDF version")
	default:
		s.setPDFVersion(w, req, user, body, 0)
	}
}

func (s service) restoreFileVersion(w http.ResponseWriter, req *http.Request, user cases.Identity) {
	number, err := strconv.Atoi(chi.URLParam(req, "version"))
	if err != nil || number < 1 || number >= maxFileVersions {
		failure(w, http.StatusBadRequest, "请选择历史版本")
		return
	}
	s.setPDFVersion(w, req, user, nil, number)
}

func (s service) setPDFVersion(w http.ResponseWriter, req *http.Request, user cases.Identity, body []byte, restore int) {
	ctx := req.Context()
	id := chi.URLParam(req, "id")
	event := "file_version_upload"
	if restore != 0 {
		event = "file_version_restore"
	}
	err := pgx.BeginFunc(ctx, s.db, func(tx pgx.Tx) error {
		if _, err := tx.Exec(ctx, "SELECT pg_advisory_xact_lock($1)", storageLock); err != nil {
			return err
		}
		entry, err := pickFile(ctx, tx, user, id)
		if err != nil {
			return err
		}
		if entry.Deleted || entry.Kind != "file" || !isPDFName(entry.Name) {
			return pgx.ErrNoRows
		}
		access, err := loadFileAccess(ctx, tx, id, user)
		if err != nil {
			return err
		}
		if !access.allows(authorization.EditFile) {
			return errFileScope
		}
		var fileID pgtype.UUID
		if err := fileID.Scan(entry.ID); err != nil {
			return err
		}
		queries := store.New(tx)
		current, err := queries.LockCurrentPDF(ctx, fileID)
		if err != nil {
			return err
		}
		if current >= maxFileVersions {
			return errVersionLimit
		}
		content := fileContent{Bytes: body}
		if restore != 0 {
			var archived store.ReadArchivedPDFRow
			archived, err = queries.ReadArchivedPDF(ctx, store.ReadArchivedPDFParams{FileID: fileID, VersionNo: int32(restore)})
			content = fileContent{Bytes: archived.Contents, Object: archived.ObjectKey, Size: archived.ObjectSize}
		} else {
			err = validatePDF(ctx, body)
		}
		if err != nil {
			return err
		}
		if err := s.checkDepartmentFileQuota(ctx, tx, user.Department, content.byteSize()); err != nil {
			return err
		}
		if err := queries.ArchiveCurrentPDF(ctx, fileID); err != nil {
			return err
		}
		if err := queries.AdvancePDFVersion(ctx, store.AdvancePDFVersionParams{
			Contents: content.Bytes, ObjectKey: content.Object, ObjectSize: content.Size, Author: pgtype.Text{String: user.Name, Valid: true}, FileID: fileID,
		}); err != nil {
			return err
		}
		return audit(ctx, tx, user, event, id)
	})
	if err != nil {
		s.recordFileFailure(req, user, id, event, err)
		respondFileError(w, err, "replace PDF version")
		return
	}
	reply(w, http.StatusOK, map[string]bool{"ok": true})
}

func (s service) recordFileFailure(req *http.Request, user cases.Identity, id, event string, cause error) {
	var parsed pgtype.UUID
	if id == "" || parsed.Scan(id) != nil {
		return
	}
	result := "failed"
	if errors.Is(cause, errFileScope) || errors.Is(cause, pgx.ErrNoRows) {
		result = "denied"
	}
	_, _ = s.db.Exec(req.Context(), `INSERT INTO pilot_audit (department,actor,action,target,source_ip,result)
		SELECT department,$2,$3,id::text,NULLIF($4,'')::inet,$5 FROM pilot_file WHERE id=$1::uuid AND department=$6`,
		id, user.Name, event, sourceIP(req.Context()), result, user.Department)
}

func isPDFName(name string) bool {
	return strings.EqualFold(path.Ext(name), ".pdf")
}

func validatePDF(ctx context.Context, source []byte) error {
	_, err := pdfEngine.Info(ctx, source)
	if errors.Is(err, pdfdoc.ErrDocument) {
		return errUnsupportedPDF
	}
	return err
}
