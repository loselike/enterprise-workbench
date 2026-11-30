package pilot

import (
	"context"
	"crypto/sha256"
	"encoding/base64"
	"errors"
	"maps"
	"net/http"
	"net/url"
	"path"
	"strings"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/golang-jwt/jwt/v5"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"workbench.local/workbench/internal/admin/store"
	"workbench.local/workbench/internal/authorization"
	"workbench.local/workbench/internal/cases"
)

type officeSettings struct {
	editor, source *url.URL
	converter      *url.URL
	secret         []byte
	firstPageSlots chan struct{}
}

func officeType(name string) (string, string) {
	ext := strings.ToLower(strings.TrimPrefix(path.Ext(name), "."))
	switch ext {
	case "doc", "docx", "odt", "rtf":
		return "word", ext
	case "xls", "xlsx", "ods":
		return "cell", ext
	case "ppt", "pptx", "odp":
		return "slide", ext
	default:
		return "", ""
	}
}

func (s service) openOfficeDocument(w http.ResponseWriter, req *http.Request, user cases.Identity) {
	session := browserSessionHash(req, s.formal != nil)
	if session == nil {
		failure(w, http.StatusUnauthorized, "请通过工作台登录后预览")
		return
	}
	ticket, digest, err := newBrowserSession()
	if err != nil {
		unavailable(w, "generate Office preview ticket")
		return
	}

	ctx := req.Context()
	var name, editor, extension string
	var firstPage bool
	err = pgx.BeginFunc(ctx, s.db, func(tx pgx.Tx) error {
		id := chi.URLParam(req, "id")
		entry, err := pickFile(ctx, tx, user, id)
		if err != nil {
			return err
		}
		editor, extension = officeType(entry.Name)
		if entry.Deleted || entry.Kind != "file" || editor == "" {
			return pgx.ErrNoRows
		}
		if entry.Size > renderedFileLimit {
			return errFileRenderLimit
		}
		access, err := loadFileAccess(ctx, tx, id, user)
		if err != nil {
			return err
		}
		if !access.allows(authorization.PreviewFile) {
			return errFileScope
		}
		name = entry.Name
		firstPage = s.filesConfig.office.converter != nil && entry.Size <= officeFirstPageInputLimit && !access.Watermark
		if _, err := tx.Exec(ctx, "DELETE FROM pilot_office_ticket WHERE expires_at<=now()"); err != nil {
			return err
		}
		var issued int
		if err := tx.QueryRow(ctx, "SELECT count(*) FROM pilot_office_ticket WHERE session_hash=$1", session).Scan(&issued); err != nil {
			return err
		}
		if issued >= 30 {
			return errOfficeRate
		}
		_, err = tx.Exec(ctx, `INSERT INTO pilot_office_ticket(token_hash,session_hash,file_id,version_no,expires_at)
			SELECT $1,$2,id,version_no,now()+interval '5 minutes' FROM pilot_file WHERE id=$3::uuid AND deleted_at IS NULL`,
			digest, session, id)
		if err != nil {
			return err
		}
		if err := saveVisit(ctx, tx, id, user.Name); err != nil {
			return err
		}
		return audit(ctx, tx, user, "file_view", id)
	})
	if err != nil {
		respondFileError(w, err, "issue Office preview ticket")
		return
	}

	office := s.filesConfig.office
	config := jwt.MapClaims{
		"documentType": editor, "width": "100%", "height": "100%",
		"document": map[string]any{
			"fileType": extension, "title": name, "key": newUUID().String(),
			"url":         office.source.JoinPath("office-source", ticket).String(),
			"permissions": map[string]bool{"edit": false, "download": false, "print": false, "comment": false, "copy": false},
		},
		"editorConfig": map[string]any{
			"mode": "view", "lang": "zh-CN",
			"customization": map[string]bool{"plugins": false, "chat": false, "help": false},
		},
	}
	claims := maps.Clone(config)
	claims["exp"] = time.Now().Add(5 * time.Minute).Unix()
	signature, err := jwt.NewWithClaims(jwt.SigningMethodHS256, claims).SignedString(office.secret)
	if err != nil {
		unavailable(w, "sign Office configuration")
		return
	}
	config["token"] = signature
	response := map[string]any{
		"script": office.editor.JoinPath("web-apps/apps/api/documents/api.js").String(),
		"config": config,
	}
	if firstPage {
		response["firstPageTicket"] = ticket
	}
	reply(w, http.StatusOK, response)
}

var errOfficeRate = errors.New("too many Office previews")

// OfficeSourceHandler is served only on the private document-service listener.
func (f FileServices) OfficeSourceHandler(db *pgxpool.Pool, formal bool) http.Handler {
	if f.office == nil {
		return nil
	}
	s := service{db: db, filesConfig: f}
	router := chi.NewRouter()
	router.Get("/office-source/{ticket}", func(w http.ResponseWriter, req *http.Request) {
		w.Header().Set("Cache-Control", "no-store")
		w.Header().Set("X-Content-Type-Options", "nosniff")
		s.officeDocumentSource(w, req, formal)
	})
	return router
}

func (s service) officeDocumentSource(w http.ResponseWriter, req *http.Request, formal bool) {
	ticket := chi.URLParam(req, "ticket")
	if len(ticket) != base64.RawURLEncoding.EncodedLen(32) {
		http.NotFound(w, req)
		return
	}
	digest := shaTicket(ticket)
	if digest == nil {
		http.NotFound(w, req)
		return
	}
	ctx, cancel := context.WithTimeout(req.Context(), 45*time.Second)
	defer cancel()
	var content fileContent
	err := pgx.BeginFunc(ctx, s.db, func(tx pgx.Tx) error {
		var session []byte
		var id string
		var version int
		if err := tx.QueryRow(ctx, `SELECT session_hash,file_id::text,version_no FROM pilot_office_ticket
			WHERE token_hash=$1 AND expires_at>now()`, digest).Scan(&session, &id, &version); err != nil {
			return err
		}
		account, err := store.New(tx).AccountForSession(ctx, store.AccountForSessionParams{TokenHash: session, Formal: formal})
		if err != nil {
			return err
		}
		if !account.AccountEnabled || account.MustChangePassword || account.Department == "" {
			return errFileScope
		}
		user := cases.Identity{Department: account.Department, Name: account.Name}
		entry, err := pickFile(ctx, tx, user, id)
		if err != nil {
			return err
		}
		if entry.Deleted || entry.Kind != "file" || entry.Size > renderedFileLimit {
			return errFileScope
		}
		access, err := loadFileAccess(ctx, tx, id, user)
		if err != nil {
			return err
		}
		if !access.allows(authorization.PreviewFile) {
			return errFileScope
		}
		return tx.QueryRow(ctx, `SELECT contents,COALESCE(object_key,''),COALESCE(object_size,octet_length(contents))
			FROM pilot_file WHERE id=$1::uuid AND version_no=$2 AND deleted_at IS NULL`, id, version).
			Scan(&content.Bytes, &content.Object, &content.Size)
	})
	if err != nil {
		respondFileError(w, err, "check Office document source")
		return
	}
	body, err := s.openFileContent(ctx, content)
	if err != nil {
		unavailable(w, "open Office document source")
		return
	}
	defer body.Close()
	w.Header().Set("Content-Type", "application/octet-stream")
	writeStoredFile(w, body, content.Size)
}

func shaTicket(ticket string) []byte {
	secret, err := base64.RawURLEncoding.Strict().DecodeString(ticket)
	if err != nil {
		return nil
	}
	digest := sha256.Sum256(secret)
	return digest[:]
}
