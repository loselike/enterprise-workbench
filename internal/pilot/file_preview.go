package pilot

import (
	"context"
	"errors"
	"mime"
	"net/http"
	"strconv"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5"

	"workbench.local/workbench/internal/authorization"
	"workbench.local/workbench/internal/cases"
	"workbench.local/workbench/internal/files/pdfdoc"
)

var pdfEngine pdfdoc.Engine

type documentBytes struct {
	Name       string
	Version    int
	Bytes      []byte
	Watermark  bool
	MemberCode string
}

func (s service) fileCenterContent(w http.ResponseWriter, req *http.Request, user cases.Identity) {
	s.serveFileBytes(w, req, user, "download", false)
}
func (s service) filePDFInfo(w http.ResponseWriter, req *http.Request, user cases.Identity) {
	s.serveFileBytes(w, req, user, "info", false)
}
func (s service) filePDFPage(w http.ResponseWriter, req *http.Request, user cases.Identity) {
	s.serveFileBytes(w, req, user, "page", false)
}
func (s service) filePDFPrint(w http.ResponseWriter, req *http.Request, user cases.Identity) {
	s.serveFileBytes(w, req, user, "print", false)
}

func documentAction(operation string) authorization.FileAction {
	switch operation {
	case "download":
		return authorization.DownloadFile
	case "print":
		return authorization.PrintFile
	case "info", "page":
		return authorization.PreviewFile
	default:
		return ""
	}
}

func readDocument(ctx context.Context, tx pgx.Tx, user cases.Identity, id string, version int, operation string, legacy bool) (documentBytes, error) {
	var document documentBytes
	entry, err := pickFile(ctx, tx, user, id)
	if err != nil {
		return document, err
	}
	if entry.Deleted || entry.Kind != "file" || (legacy && entry.Space != "department") {
		return document, pgx.ErrNoRows
	}
	access, err := loadFileAccess(ctx, tx, id, user)
	if err != nil {
		return document, err
	}
	if !access.allows(documentAction(operation)) {
		return document, errFileScope
	}
	if !isPDFName(entry.Name) && (version != 0 || operation != "download" || access.Watermark) {
		return document, errUnsupportedPDF
	}
	document.Name, document.Watermark = entry.Name, access.Watermark
	if access.Watermark {
		if err := tx.QueryRow(ctx, "SELECT code FROM pilot_directory_person WHERE department=$1 AND name=$2",
			user.Department, user.Name).Scan(&document.MemberCode); err != nil {
			return document, err
		}
	}
	err = tx.QueryRow(ctx, `SELECT f.version_no, f.contents FROM pilot_file f
		WHERE f.id=$1::uuid AND ($2=0 OR f.version_no=$2) UNION ALL
		SELECT v.version_no, v.contents FROM pilot_file_version v
		WHERE v.file_id=$1::uuid AND v.version_no=$2`, id, version).Scan(&document.Version, &document.Bytes)
	return document, err
}

func (s service) serveFileBytes(w http.ResponseWriter, req *http.Request, user cases.Identity, operation string, legacy bool) {
	id := chi.URLParam(req, "id")
	version := 0
	if value := req.URL.Query().Get("version"); value != "" {
		var err error
		version, err = strconv.Atoi(value)
		if err != nil || version < 1 || version > maxFileVersions {
			failure(w, http.StatusBadRequest, "请选择有效的文件版本")
			return
		}
	}
	page, width := 1, 1400
	event := "file_view"
	switch operation {
	case "download":
		event = "file_download"
	case "print":
		event = "file_print"
	case "page":
		var err error
		page, err = strconv.Atoi(req.URL.Query().Get("page"))
		if err != nil || page < 1 || page > pdfdoc.MaxPages {
			failure(w, http.StatusBadRequest, "请选择有效页码")
			return
		}
		if req.URL.Query().Get("thumbnail") == "1" {
			width = 160
		}
	}
	ctx, cancel := context.WithTimeout(req.Context(), 12*time.Second)
	defer cancel()
	var document documentBytes
	err := pgx.BeginFunc(ctx, s.db, func(tx pgx.Tx) error {
		if _, err := tx.Exec(ctx, "SELECT pg_advisory_xact_lock_shared($1)", storageLock); err != nil {
			return err
		}
		var err error
		document, err = readDocument(ctx, tx, user, id, version, operation, legacy)
		return err
	})
	var output []byte
	var pages int
	contentType := "application/octet-stream"
	if err == nil {
		mark := ""
		if document.Watermark {
			mark = document.MemberCode + " | " + time.Now().UTC().Format("2006-01-02 15:04 UTC")
		}
		switch operation {
		case "info":
			pages, err = pdfEngine.Info(ctx, document.Bytes)
		case "page":
			contentType = "image/jpeg"
			output, err = pdfEngine.Page(ctx, document.Bytes, page, width, mark)
		case "print":
			contentType = "application/pdf"
			output, err = pdfEngine.Export(ctx, document.Bytes, mark)
		case "download":
			output = document.Bytes
			if document.Watermark {
				contentType = "application/pdf"
				output, err = pdfEngine.Export(ctx, document.Bytes, mark)
			}
		}
	}
	if errors.Is(err, pdfdoc.ErrDocument) {
		err = errUnsupportedPDF
	}
	record := operation == "download" || operation == "print" || (operation == "page" && width != 160)
	if err == nil && operation != "info" {
		err = pgx.BeginFunc(ctx, s.db, func(tx pgx.Tx) error {
			if _, err := tx.Exec(ctx, "SELECT pg_advisory_xact_lock_shared($1)", storageLock); err != nil {
				return err
			}
			current, err := loadFileAccess(ctx, tx, id, user)
			if err != nil {
				return err
			}
			var active bool
			if err := tx.QueryRow(ctx, "SELECT deleted_at IS NULL FROM pilot_file WHERE id=$1::uuid", id).Scan(&active); err != nil {
				return err
			}
			if !active || !current.allows(documentAction(operation)) || current.Watermark != document.Watermark {
				return errFileScope
			}
			if !record {
				return nil
			}
			if err := saveVisit(ctx, tx, id, user.Name); err != nil {
				return err
			}
			return audit(ctx, tx, user, event, id)
		})
	}
	if err != nil {
		if record || operation == "info" {
			s.recordFileFailure(req, user, id, event, err)
		}
		respondFileError(w, err, "read document")
		return
	}
	if operation == "info" {
		reply(w, http.StatusOK, map[string]int{"pages": pages, "version": document.Version})
		return
	}
	w.Header().Set("Content-Type", contentType)
	if operation == "download" {
		w.Header().Set("Content-Disposition", mime.FormatMediaType("attachment", map[string]string{"filename": document.Name}))
	}
	_, _ = w.Write(output)
}
