package pilot

import (
	"bytes"
	"context"
	"errors"
	"io"
	"math"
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
	errVersionLimit   = errors.New("file version number limit")
	errVersionChanged = errors.New("current file version changed")
)

const fileVersionPageSize = 50
const maxFileVersionNumber = math.MaxInt32

type documentVersion struct {
	Number    int       `json:"number"`
	Author    string    `json:"author"`
	CreatedAt time.Time `json:"createdAt"`
	Size      int64     `json:"size"`
	Current   bool      `json:"current"`
}

func parseFileVersion(raw string) (int, bool) {
	version, err := strconv.Atoi(raw)
	return version, err == nil && version > 0 && version <= maxFileVersionNumber
}

func fileVersionTag(version int32) string {
	return `"v` + strconv.FormatInt(int64(version), 10) + `"`
}

func (s service) fileVersions(w http.ResponseWriter, req *http.Request, user cases.Identity) {
	id := chi.URLParam(req, "id")
	ctx := req.Context()
	var before int
	if raw := req.URL.Query().Get("before"); raw != "" {
		var ok bool
		before, ok = parseFileVersion(raw)
		if !ok {
			failure(w, http.StatusBadRequest, "请选择有效的文件版本")
			return
		}
	}
	var versions []documentVersion
	err := pgx.BeginFunc(ctx, s.db, func(tx pgx.Tx) error {
		if _, err := tx.Exec(ctx, "SELECT pg_advisory_xact_lock_shared($1)", storageLock); err != nil {
			return err
		}
		entry, err := pickFile(ctx, tx, user, id)
		if err != nil {
			return err
		}
		if entry.Deleted || entry.Kind != "file" {
			return pgx.ErrNoRows
		}
		rows, err := tx.Query(ctx, `SELECT * FROM (
		    SELECT version_no, COALESCE(modified_by,uploaded_by), modified_at,
		        COALESCE(object_size,octet_length(contents)), true FROM pilot_file WHERE id=$1::uuid
		    UNION ALL
		    SELECT version_no, author, created_at, COALESCE(object_size,octet_length(contents)),false
		        FROM pilot_file_version WHERE file_id=$1::uuid
		) history WHERE $2=0 OR version_no<$2 ORDER BY version_no DESC LIMIT $3`,
			id, before, fileVersionPageSize)
		if err == nil {
			versions, err = pgx.CollectRows(rows, pgx.RowToStructByPos[documentVersion])
		}
		return err
	})
	if err != nil {
		respondFileError(w, err, "list file versions")
		return
	}
	if versions == nil {
		versions = []documentVersion{}
	}
	reply(w, http.StatusOK, versions)
}

func editableVersionFile(ctx context.Context, tx pgx.Tx, user cases.Identity, id string) (fileEntry, error) {
	entry, err := pickFile(ctx, tx, user, id)
	if err != nil {
		return entry, err
	}
	if entry.Deleted || entry.Kind != "file" {
		return entry, pgx.ErrNoRows
	}
	access, err := loadFileAccess(ctx, tx, id, user)
	if err != nil {
		return entry, err
	}
	if !access.allows(authorization.EditFile) {
		return entry, errFileScope
	}
	return entry, nil
}

func (s service) beginFileVersion(req *http.Request, user cases.Identity, id string) (fileEntry, int32, error) {
	ctx := req.Context()
	var entry fileEntry
	var current int32
	err := pgx.BeginFunc(ctx, s.db, func(tx pgx.Tx) error {
		if _, err := tx.Exec(ctx, "SELECT pg_advisory_xact_lock_shared($1)", storageLock); err != nil {
			return err
		}
		var err error
		entry, err = editableVersionFile(ctx, tx, user, id)
		if err != nil {
			return err
		}
		if err := tx.QueryRow(ctx, "SELECT version_no FROM pilot_file WHERE id=$1::uuid", id).Scan(&current); err != nil {
			return err
		}
		if expected := strings.TrimSpace(req.Header.Get("If-Match")); expected != "" && expected != fileVersionTag(current) {
			return errVersionChanged
		}
		if current >= maxFileVersionNumber {
			return errVersionLimit
		}
		limit := s.fileUploadLimit()
		if isPDFName(entry.Name) {
			limit = fileLimit
		}
		if req.ContentLength > 0 && req.ContentLength <= int64(limit) {
			return s.checkDepartmentFileQuota(ctx, tx, user.Department, req.ContentLength)
		}
		return nil
	})
	return entry, current, err
}

func (s service) uploadFileVersion(w http.ResponseWriter, req *http.Request, user cases.Identity) {
	id := chi.URLParam(req, "id")
	entry, current, err := s.beginFileVersion(req, user, id)
	if err != nil {
		s.recordFileFailure(req, user, id, "file_version_upload", err)
		respondFileError(w, err, "check file version destination")
		return
	}
	pdf := isPDFName(entry.Name)
	limit := s.fileUploadLimit()
	if pdf {
		limit = fileLimit
	}
	if req.ContentLength > int64(limit) {
		failure(w, http.StatusRequestEntityTooLarge, "单个版本最多 "+strconv.Itoa(limit/(1<<20))+" MB")
		return
	}
	if !pdf && s.useFileObject(req.ContentLength) {
		s.uploadObjectVersion(w, req, user, id, current)
		return
	}

	body, err := io.ReadAll(http.MaxBytesReader(w, req.Body, fileLimit))
	var tooLarge *http.MaxBytesError
	switch {
	case errors.As(err, &tooLarge):
		failure(w, http.StatusRequestEntityTooLarge, "单个版本最多 5 MB")
		return
	case err != nil || len(body) == 0:
		failure(w, http.StatusBadRequest, "请选择可读取的非空文件")
		return
	}
	if pdf {
		if !bytes.HasPrefix(body, []byte("%PDF-")) {
			respondFileError(w, errUnsupportedPDF, "read PDF version")
			return
		}
		if err := validatePDF(req.Context(), body); err != nil {
			respondFileError(w, err, "validate PDF version")
			return
		}
	}
	content := fileContent{Bytes: body}
	if s.useFileObject(int64(len(body))) {
		select {
		case s.filesConfig.slots <- struct{}{}:
			defer func() { <-s.filesConfig.slots }()
		default:
			fileTransferBusy(w)
			return
		}
		content, err = s.stageFileObject(req.Context(), bytes.NewReader(body), int64(len(body)))
		if err != nil {
			unavailable(w, "stage file version")
			return
		}
		defer s.expireUncommittedFileObject(req.Context(), content.Object)
	}
	s.setFileVersion(w, req, user, id, current, content, 0)
}

func (s service) uploadObjectVersion(w http.ResponseWriter, req *http.Request, user cases.Identity, id string, current int32) {
	select {
	case s.filesConfig.slots <- struct{}{}:
		defer func() { <-s.filesConfig.slots }()
	default:
		fileTransferBusy(w)
		return
	}
	ctx, cancel := fileTransferContext(w, req)
	defer cancel()
	content, err := s.stageUploadBody(ctx, w, req, false)
	if err != nil {
		unavailable(w, "stage large file version")
		return
	}
	defer s.expireUncommittedFileObject(ctx, content.Object)
	s.setFileVersion(w, req.WithContext(ctx), user, id, current, content, 0)
}

func (s service) restoreFileVersion(w http.ResponseWriter, req *http.Request, user cases.Identity) {
	number, ok := parseFileVersion(chi.URLParam(req, "version"))
	if !ok {
		failure(w, http.StatusBadRequest, "请选择历史版本")
		return
	}
	id := chi.URLParam(req, "id")
	_, current, err := s.beginFileVersion(req, user, id)
	if err != nil {
		s.recordFileFailure(req, user, id, "file_version_restore", err)
		respondFileError(w, err, "check file version restore")
		return
	}
	s.setFileVersion(w, req, user, id, current, fileContent{}, number)
}

func (s service) setFileVersion(w http.ResponseWriter, req *http.Request, user cases.Identity, id string, expected int32, content fileContent, restore int) {
	ctx := req.Context()
	event := "file_version_upload"
	if restore > 0 {
		event = "file_version_restore"
	}
	var version int32
	err := pgx.BeginFunc(ctx, s.db, func(tx pgx.Tx) error {
		if _, err := tx.Exec(ctx, "SELECT pg_advisory_xact_lock($1)", storageLock); err != nil {
			return err
		}
		entry, err := editableVersionFile(ctx, tx, user, id)
		if err != nil {
			return err
		}
		if err := s.recheckUploadAccount(req, tx, user); err != nil {
			return err
		}
		var fileID pgtype.UUID
		if err := fileID.Scan(entry.ID); err != nil {
			return err
		}
		queries := store.New(tx)
		current, err := queries.LockCurrentFile(ctx, fileID)
		if err != nil {
			return err
		}
		if current != expected {
			return errVersionChanged
		}
		if restore > 0 {
			archived, err := queries.ReadArchivedFile(ctx, store.ReadArchivedFileParams{FileID: fileID, VersionNo: int32(restore)})
			if err != nil {
				return err
			}
			content = fileContent{Bytes: archived.Contents, Object: archived.ObjectKey, Size: archived.ObjectSize}
		}
		if err := s.checkDepartmentFileQuota(ctx, tx, user.Department, content.byteSize()); err != nil {
			return err
		}
		if restore == 0 && content.Object != "" {
			if err := consumeFileObject(ctx, tx, content.Object); err != nil {
				return err
			}
		}
		if err := queries.ArchiveCurrentFile(ctx, fileID); err != nil {
			return err
		}
		if err := queries.AdvanceFileVersion(ctx, store.AdvanceFileVersionParams{
			Contents: content.Bytes, ObjectKey: content.Object, ObjectSize: content.Size, Author: pgtype.Text{String: user.Name, Valid: true}, FileID: fileID,
		}); err != nil {
			return err
		}
		version = current + 1
		return audit(ctx, tx, user, event, id)
	})
	if err != nil {
		s.recordFileFailure(req, user, id, event, err)
		respondFileError(w, err, "replace file version")
		return
	}
	w.Header().Set("ETag", fileVersionTag(version))
	reply(w, http.StatusOK, map[string]any{"ok": true, "version": version})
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
