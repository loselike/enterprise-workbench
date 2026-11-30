package pilot

import (
	"errors"
	"net/http"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"

	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"

	"workbench.local/workbench/internal/admin/store"
	"workbench.local/workbench/internal/authorization"
	"workbench.local/workbench/internal/cases"
)

func (s service) homeTasks(w http.ResponseWriter, req *http.Request, user cases.Identity) {
	const pageSize = 12
	offset, ok := assignmentPage(w, req, pageSize)
	if !ok {
		return
	}
	code := accountAccess(req.Context()).Code
	rows, err := s.db.Query(req.Context(), `
		SELECT c.id, c.source_case_id, c.case_serial, b.source_batch_code, c.current_assignee
		FROM collection_case c JOIN import_batch b ON b.id=c.batch_id
		WHERE c.scope_key=$1 AND c.current_assignee=$2 AND $2<>''
		ORDER BY c.id LIMIT $3 OFFSET $4`, user.Department, code, pageSize+1, offset)
	if err != nil {
		unavailable(w, "list personal case tasks")
		return
	}
	tasks, err := pgx.CollectRows(rows, pgx.RowToStructByPos[caseRow])
	if err != nil {
		unavailable(w, "read personal case tasks")
		return
	}
	reply(w, http.StatusOK, map[string]any{"items": tasks[:min(pageSize, len(tasks))], "hasNext": len(tasks) > pageSize})
}

type homeAnnouncement struct {
	ID          string    `json:"id"`
	Title       string    `json:"title"`
	Body        string    `json:"body"`
	Publisher   string    `json:"publisher"`
	PublishedAt time.Time `json:"publishedAt"`
	Read        bool      `json:"read"`
}

func (s service) announcementPublisher(account store.AccountAccessRow) bool {
	facts := accountPolicy(account)
	facts.Formal = s.formal != nil
	facts.AnnouncementPublisher = s.announcementPublisherCode != "" && s.announcementPublisherCode == account.Code
	return facts.Allows(authorization.PublishAnnouncement)
}

func (s service) listHomeAnnouncements(w http.ResponseWriter, req *http.Request, _ cases.Identity) {
	const pageSize = 12
	offset, ok := assignmentPage(w, req, pageSize)
	if !ok {
		return
	}
	account := accountAccess(req.Context())
	rows, err := s.db.Query(req.Context(), `
		SELECT a.id::text,a.title,a.body,a.publisher_name,a.published_at,r.read_at IS NOT NULL
		FROM workbench_announcement a LEFT JOIN workbench_announcement_read r
		  ON r.announcement_id=a.id AND r.person_code=$1
		ORDER BY a.published_at DESC,a.id DESC LIMIT $2 OFFSET $3`, account.Code, pageSize+1, offset)
	if err != nil {
		unavailable(w, "list company announcements")
		return
	}
	items, err := pgx.CollectRows(rows, pgx.RowToStructByPos[homeAnnouncement])
	if err != nil {
		unavailable(w, "read company announcements")
		return
	}
	reply(w, http.StatusOK, map[string]any{"items": items[:min(pageSize, len(items))], "hasNext": len(items) > pageSize, "canPublish": s.announcementPublisher(account)})
}

func (s service) publishHomeAnnouncement(w http.ResponseWriter, req *http.Request, user cases.Identity) {
	if !s.announcementPublisher(accountAccess(req.Context())) {
		failure(w, http.StatusForbidden, "当前账号无权发布公司公告")
		return
	}
	var body struct {
		Title string `json:"title"`
		Body  string `json:"body"`
	}
	if !readJSONLimit(w, req, &body, 32<<10) {
		return
	}
	body.Title = strings.TrimSpace(body.Title)
	body.Body = strings.TrimSpace(body.Body)
	runes := utf8.RuneCountInString(body.Body)
	if !validActivationField(body.Title, 120) || runes < 1 || runes > 4000 ||
		strings.ContainsFunc(body.Body, func(r rune) bool { return unicode.IsControl(r) && r != '\n' && r != '\r' && r != '\t' }) {
		failure(w, http.StatusBadRequest, "请填写标题和正文，标题最多 120 字，正文最多 4000 字")
		return
	}
	ctx := req.Context()
	var issued homeAnnouncement
	denied := errors.New("announcement permission revoked")
	err := pgx.BeginFunc(ctx, s.db, func(tx pgx.Tx) error {
		account, err := store.New(tx).LockAccountForSignIn(ctx, store.LockAccountForSignInParams{Department: user.Department, Actor: user.Name})
		if err != nil {
			return err
		}
		if !s.announcementPublisher(store.AccountAccessRow(account)) || account.Code != accountAccess(ctx).Code {
			return denied
		}
		err = tx.QueryRow(ctx, `
			INSERT INTO workbench_announcement(title,body,publisher_code,publisher_name)
			VALUES ($1,$2,$3,$4) RETURNING id::text,title,body,publisher_name,published_at`,
			body.Title, body.Body, account.Code, user.Name).Scan(&issued.ID, &issued.Title, &issued.Body, &issued.Publisher, &issued.PublishedAt)
		if err != nil {
			return err
		}
		return audit(ctx, tx, user, "admin_company_announcement", issued.ID)
	})
	switch {
	case errors.Is(err, denied) || errors.Is(err, pgx.ErrNoRows):
		failure(w, http.StatusForbidden, "当前账号无权发布公司公告")
	case err != nil:
		unavailable(w, "publish company announcement")
	default:
		s.publishChatUpdate("workbench", "announcement", 0)
		reply(w, http.StatusCreated, issued)
	}
}

func (s service) readHomeAnnouncement(w http.ResponseWriter, req *http.Request, _ cases.Identity) {
	var id pgtype.UUID
	if id.Scan(chi.URLParam(req, "id")) != nil || !id.Valid {
		failure(w, http.StatusNotFound, "公告不存在")
		return
	}
	var exists bool
	err := s.db.QueryRow(req.Context(), `
		WITH receipt AS (
		  INSERT INTO workbench_announcement_read (announcement_id,person_code)
		  SELECT id,$2 FROM workbench_announcement WHERE id=$1 ON CONFLICT DO NOTHING
		)
		SELECT EXISTS(SELECT 1 FROM workbench_announcement WHERE id=$1)`, id, accountAccess(req.Context()).Code).Scan(&exists)
	switch {
	case err != nil:
		unavailable(w, "record announcement receipt")
	case !exists:
		failure(w, http.StatusNotFound, "公告不存在")
	default:
		w.WriteHeader(http.StatusNoContent)
	}
}
