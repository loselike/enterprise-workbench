package pilot

import (
	"crypto/rand"
	"errors"
	"io"
	"net/http"
	"strconv"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"

	"workbench.local/workbench/internal/cases"
)

type message struct {
	ID        int64     `json:"id"`
	Sender    string    `json:"sender"`
	Body      string    `json:"body"`
	CreatedAt time.Time `json:"createdAt"`
}

func recentLimit(w http.ResponseWriter, req *http.Request) (int, bool) {
	raw := req.URL.Query().Get("limit")
	if raw == "" {
		return 100, true
	}
	limit, err := strconv.Atoi(raw)
	if err != nil || limit < 1 || limit > 100 {
		failure(w, http.StatusBadRequest, "读取条数必须为 1 至 100")
		return 0, false
	}
	return limit, true
}

func (s service) messages(w http.ResponseWriter, req *http.Request, user cases.Identity) {
	limit, ok := recentLimit(w, req)
	if !ok {
		return
	}
	rows, err := s.db.Query(req.Context(), `
	    SELECT id, sender, CASE WHEN body = '' THEN '[附件]' ELSE body END, created_at FROM (
	        SELECT id, sender, body, created_at FROM pilot_message
	        WHERE department = $1 AND thread_key = 'department' ORDER BY id DESC LIMIT $2
	    ) AS recent ORDER BY id`, user.Department, limit)
	if err != nil {
		unavailable(w, "list messages")
		return
	}
	items, err := pgx.CollectRows(rows, pgx.RowToStructByPos[message])
	if err != nil {
		unavailable(w, "decode messages")
		return
	}
	reply(w, http.StatusOK, items)
}

func (s service) sendMessage(w http.ResponseWriter, req *http.Request, user cases.Identity) {
	var input struct {
		Body string `json:"body"`
	}
	if !readJSON(w, req, &input) {
		return
	}
	input.Body = strings.TrimSpace(input.Body)
	if count := utf8.RuneCountInString(input.Body); count < 1 || count > 1000 || strings.ContainsRune(input.Body, 0) {
		failure(w, http.StatusBadRequest, "消息须包含 1 至 1000 个字符")
		return
	}
	var result message
	err := s.db.QueryRow(req.Context(), `
	    INSERT INTO pilot_message (department, sender, body) VALUES ($1, $2, $3)
	    RETURNING id, sender, body, created_at`,
		user.Department, user.Name, input.Body).Scan(&result.ID, &result.Sender, &result.Body, &result.CreatedAt)
	if err != nil {
		unavailable(w, "send message")
		return
	}
	reply(w, http.StatusCreated, result)
}

type sharedFile struct {
	ID        string    `json:"id"`
	Name      string    `json:"name"`
	Uploader  string    `json:"uploader"`
	Size      int       `json:"size"`
	CreatedAt time.Time `json:"createdAt"`
}

func (s service) files(w http.ResponseWriter, req *http.Request, user cases.Identity) {
	limit, ok := recentLimit(w, req)
	if !ok {
		return
	}
	rows, err := s.db.Query(req.Context(), `
	    SELECT id::text, name, uploaded_by, octet_length(contents), created_at
	    FROM pilot_file f CROSS JOIN LATERAL pilot_file_access(f.id,$1,$2) access
	    WHERE department = $1 AND access.level<>'deny' AND space='department' AND kind='file' AND deleted_at IS NULL ORDER BY created_at DESC, id LIMIT $3`, user.Department, user.Name, limit)
	if err != nil {
		unavailable(w, "list files")
		return
	}
	items, err := pgx.CollectRows(rows, pgx.RowToStructByPos[sharedFile])
	if err != nil {
		unavailable(w, "decode files")
		return
	}
	reply(w, http.StatusOK, items)
}

const fileLimit = 5 << 20

var errQuota = errors.New("file quota reached")

func validFilename(name string) bool {
	return name != "" && name != "." && name != ".." && utf8.RuneCountInString(name) <= 180 &&
		utf8.ValidString(name) && !strings.ContainsAny(name, "/\\") && !strings.ContainsFunc(name, unicode.IsControl)
}

func (s service) uploadFile(w http.ResponseWriter, req *http.Request, user cases.Identity) {
	name := strings.TrimSpace(req.URL.Query().Get("name"))
	if !validFilename(name) {
		failure(w, http.StatusBadRequest, "请输入有效的文件名")
		return
	}
	body, err := io.ReadAll(http.MaxBytesReader(w, req.Body, fileLimit))
	var tooLarge *http.MaxBytesError
	if errors.As(err, &tooLarge) {
		failure(w, http.StatusRequestEntityTooLarge, "试运行单个文件限 5 MB")
		return
	}
	if err != nil || len(body) == 0 {
		failure(w, http.StatusBadRequest, "请选择可读取的非空文件")
		return
	}
	ctx := req.Context()
	id := newUUID()
	err = pgx.BeginFunc(ctx, s.db, func(tx pgx.Tx) error {
		// Concurrent uploads to the same department share one quota.
		if _, err := tx.Exec(ctx, "SELECT pg_advisory_xact_lock($1)", storageLock); err != nil {
			return err
		}
		if err := storageCapacityFor(ctx, tx, user.Department, 1); err != nil {
			return err
		}
		if _, err := tx.Exec(ctx, `INSERT INTO pilot_file (id, department, name, uploaded_by, contents)
		    VALUES ($1, $2, $3, $4, $5)`, id, user.Department, name, user.Name, body); err != nil {
			return err
		}
		return audit(ctx, tx, user, "file_upload", id.String())
	})
	switch {
	case errors.Is(err, errQuota):
		failure(w, http.StatusConflict, "试运行每个部门限 120 个存储项")
	case err != nil:
		unavailable(w, "upload file")
	default:
		reply(w, http.StatusCreated, map[string]string{"id": id.String()})
	}
}

func (s service) downloadFile(w http.ResponseWriter, req *http.Request, user cases.Identity) {
	s.serveFileBytes(w, req, user, "download", true)
}

func newUUID() pgtype.UUID {
	var id pgtype.UUID
	rand.Read(id.Bytes[:])
	id.Bytes[6] = id.Bytes[6]&0x0f | 0x40
	id.Bytes[8] = id.Bytes[8]&0x3f | 0x80
	id.Valid = true
	return id
}
