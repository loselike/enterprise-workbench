package pilot

import (
	"errors"
	"net/http"
	"slices"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"

	"workbench.local/workbench/internal/cases"
)

type notificationPreferences struct {
	Banner     bool   `json:"banner"`
	Desktop    bool   `json:"desktop"`
	Sound      bool   `json:"sound"`
	QuietStart string `json:"quietStart"`
	QuietEnd   string `json:"quietEnd"`
}

type notificationThread struct {
	Key      string `json:"key"`
	Mode     string `json:"mode"`
	Unread   int    `json:"unread"`
	Mentions int    `json:"mentions"`
}

type notificationItem struct {
	Key       string    `json:"key"`
	Category  string    `json:"category"`
	Thread    string    `json:"thread,omitempty"`
	MessageID string    `json:"messageId,omitempty"`
	ID        string    `json:"id,omitempty"`
	Title     string    `json:"title"`
	Sender    string    `json:"sender"`
	Preview   string    `json:"preview"`
	CreatedAt time.Time `json:"createdAt"`
}

const notificationPageSize = 12

type notificationPage struct {
	category string
	before   *time.Time
	key      string
}

func parseNotificationPage(req *http.Request) (notificationPage, bool) {
	query := req.URL.Query()
	page := notificationPage{category: query.Get("category")}
	switch page.category {
	case "", "all", "direct", "mention", "group", "announcements":
	default:
		return page, false
	}
	if cursor := query.Get("before"); cursor != "" {
		at, key, ok := strings.Cut(cursor, "|")
		t, err := time.Parse(time.RFC3339Nano, at)
		if page.category == "" || !ok || err != nil || key == "" || len(key) > 128 {
			return page, false
		}
		page.before, page.key = &t, key
	}
	return page, true
}

func defaultNotificationMode(kind string) string {
	if kind == "direct" {
		return "all"
	}
	return "mentions"
}

func (s service) notifications(w http.ResponseWriter, req *http.Request, user cases.Identity) {
	page, ok := parseNotificationPage(req)
	if !ok {
		failure(w, http.StatusBadRequest, "请选择有效的通知分类或分页位置")
		return
	}
	now := time.Now()
	ctx := req.Context()
	code := accountAccess(ctx).Code

	threads, err := s.activeChatThreads(ctx, user)
	if err != nil {
		unavailable(w, "load notification threads")
		return
	}
	threads = slices.DeleteFunc(threads, func(thread chatThread) bool { return thread.Kind == "system" || thread.RosterOnly })
	scopes := make([]string, 0, len(threads))
	kinds := make([]string, 0, len(threads))
	keys := make([]string, 0, len(threads))
	cutoffs := make([]int64, 0, len(threads))
	defaults := make([]string, 0, len(threads))
	titles := make([]string, 0, len(threads))
	for _, thread := range threads {
		scopes = append(scopes, thread.storage)
		kinds = append(kinds, thread.sqlKey)
		keys = append(keys, thread.Key)
		cutoffs = append(cutoffs, thread.visibleAfter)
		defaults = append(defaults, defaultNotificationMode(thread.Kind))
		titles = append(titles, thread.Title)
	}
	w.Header().Set("Cache-Control", "no-store")
	if page.category != "" {
		items, _, err := s.notificationItems(req, user, page, scopes, kinds, keys, cutoffs, defaults, titles)
		if err != nil {
			unavailable(w, "load notification page")
			return
		}
		next := ""
		if len(items) > notificationPageSize {
			items = items[:notificationPageSize]
			last := items[len(items)-1]
			next = last.CreatedAt.Format(time.RFC3339Nano) + "|" + last.Key
		}
		reply(w, http.StatusOK, map[string]any{"items": items, "nextCursor": next})
		return
	}

	prefs := notificationPreferences{Banner: true}
	err = s.db.QueryRow(ctx, `SELECT banner,desktop,sound,quiet_start,quiet_end
		FROM workbench_notification_preferences WHERE person_code=$1`, code).
		Scan(&prefs.Banner, &prefs.Desktop, &prefs.Sound, &prefs.QuietStart, &prefs.QuietEnd)
	if err != nil && !errors.Is(err, pgx.ErrNoRows) {
		unavailable(w, "load notification preferences")
		return
	}
	rows, err := s.db.Query(ctx, `SELECT t.key,coalesce(p.mode,t.default_mode),counts.unread,counts.mentions
		FROM unnest($1::text[],$2::text[],$3::text[],$4::bigint[],$5::text[]) AS t(scope,kind,key,cutoff,default_mode)
		LEFT JOIN workbench_chat_notification_mode p ON p.person_code=$7 AND p.scope_key=t.scope AND p.thread_kind=t.kind
		LEFT JOIN pilot_chat_read r ON r.department=t.scope AND r.thread_key=t.kind AND r.member=$6
		CROSS JOIN LATERAL (
			SELECT count(*) AS unread,count(*) FILTER (WHERE $6=ANY(m.mentions)) AS mentions
			FROM pilot_message m WHERE m.department=t.scope AND m.thread_key=t.kind AND m.sender<>$6
			AND m.id>greatest(t.cutoff,coalesce(r.through_id,0))
		) counts`, scopes, kinds, keys, cutoffs, defaults, user.Name, code)
	if err != nil {
		unavailable(w, "load notification counts")
		return
	}
	inbox, err := pgx.CollectRows(rows, func(row pgx.CollectableRow) (thread notificationThread, err error) {
		err = row.Scan(&thread.Key, &thread.Mode, &thread.Unread, &thread.Mentions)
		return
	})
	if err != nil {
		unavailable(w, "read notification counts")
		return
	}
	items, pendingTotal, err := s.notificationItems(req, user, page, scopes, kinds, keys, cutoffs, defaults, titles)
	if err != nil {
		unavailable(w, "load notification items")
		return
	}
	for _, thread := range inbox {
		switch thread.Mode {
		case "all":
			pendingTotal += thread.Unread
		case "mentions":
			pendingTotal += thread.Mentions
		}
	}
	reply(w, http.StatusOK, map[string]any{
		"account": code, "preferences": prefs, "threads": inbox, "items": items,
		"pendingTotal": pendingTotal, "live": s.chatDelivery != nil, "serverTime": now,
	})
}

func (s service) notificationItems(req *http.Request, user cases.Identity, page notificationPage,
	scopes, kinds, keys []string, cutoffs []int64, defaults, titles []string) ([]notificationItem, int, error) {
	ctx := req.Context()
	code := accountAccess(ctx).Code
	threadLimit, companyLimit, limit := 8, 20, 80
	threadOrder := "m.id DESC"
	if page.category != "" {
		threadLimit = notificationPageSize + 1
		companyLimit, limit = threadLimit, threadLimit
		threadOrder = "m.created_at DESC, message.key DESC"
	}
	rows, err := s.db.Query(ctx, `WITH threads AS (
		SELECT t.*,coalesce(p.mode,t.default_mode) AS mode
		FROM unnest($1::text[],$2::text[],$3::text[],$4::bigint[],$5::text[],$8::text[]) AS t(scope,kind,key,cutoff,default_mode,title)
		LEFT JOIN workbench_chat_notification_mode p ON p.person_code=$7 AND p.scope_key=t.scope AND p.thread_kind=t.kind
	), chat AS (
		SELECT m.key,m.category,
		    t.key AS thread,m.id::text AS message_id,'' AS id,t.title,m.sender,
		    CASE WHEN m.body='' THEN '[附件]' ELSE left(m.body,160) END AS preview,m.created_at AS at
		FROM threads t
		LEFT JOIN pilot_chat_read r ON r.department=t.scope AND r.thread_key=t.kind AND r.member=$6
		CROSS JOIN LATERAL (
		    SELECT m.id,m.sender,m.body,m.created_at,message.* FROM pilot_message m
		    CROSS JOIN LATERAL (SELECT 'chat:'||m.id AS key,
		        CASE WHEN $6=ANY(m.mentions) THEN 'mention' WHEN t.kind='direct' THEN 'direct' ELSE 'group' END AS category) message
		    WHERE m.department=t.scope AND m.thread_key=t.kind AND m.sender<>$6
		      AND m.id>greatest(t.cutoff,coalesce(r.through_id,0))
		      AND (t.mode='all' OR (t.mode='mentions' AND $6=ANY(m.mentions)))
		      AND ($9='' OR $9='all' OR message.category=$9)
		      AND ($10::timestamptz IS NULL OR (m.created_at,message.key) < ($10,$11::text))
		    ORDER BY `+threadOrder+` LIMIT $12
		) m
	), unread_company AS NOT MATERIALIZED (
		SELECT 'company:'||a.id AS key,'company' AS category,'' AS thread,'' AS message_id,a.id::text AS id,
		    a.title,a.publisher_name AS sender,a.body AS preview,a.published_at AS at
		FROM workbench_announcement a LEFT JOIN workbench_announcement_read r ON r.announcement_id=a.id AND r.person_code=$7
		WHERE ($9 IN ('','all','announcements')) AND r.person_code IS NULL AND a.publisher_code<>$7
	), company AS (
		SELECT * FROM unread_company WHERE ($10::timestamptz IS NULL OR (at,key) < ($10,$11::text))
		ORDER BY at DESC,key DESC LIMIT $13
	), group_announcements AS (
		SELECT 'group:'||g.id||':'||extract(epoch FROM g.announcement_at)::text AS key,'group-announcement' AS category,
		    t.key AS thread,'' AS message_id,g.id::text AS id,t.title,g.announcement_author AS sender,g.announcement AS preview,g.announcement_at AS at
		FROM threads t JOIN pilot_chat_group g ON g.id=CASE WHEN t.kind='group' THEN substring(t.scope FROM 7)::uuid END
		LEFT JOIN pilot_chat_group_member_policy membership ON membership.group_id=g.id AND membership.person_code=$7
		LEFT JOIN workbench_group_announcement_seen r ON r.group_id=g.id AND r.person_code=$7
		WHERE ($9 IN ('','all','announcements')) AND t.mode<>'mute' AND g.announcement_at IS NOT NULL AND g.announcement_author<>$6
		  AND (r.announcement_at IS NULL OR r.announcement_at<g.announcement_at)
		  AND g.announcement_at>=coalesce(membership.joined_at,
		    CASE WHEN t.cutoff=0 THEN '-infinity'::timestamptz
		         ELSE coalesce((SELECT created_at FROM pilot_message WHERE id=t.cutoff),'infinity'::timestamptz) END)
	)
	SELECT items.*, CASE WHEN $9='' THEN ((SELECT count(*) FROM unread_company) + (SELECT count(*) FROM group_announcements))
	    ELSE 0 END AS announcement_count
	FROM (SELECT * FROM chat UNION ALL SELECT * FROM company UNION ALL SELECT * FROM group_announcements
	    WHERE ($10::timestamptz IS NULL OR (at,key) < ($10,$11::text))) items
	ORDER BY at DESC,key DESC LIMIT $14`, scopes, kinds, keys, cutoffs, defaults, user.Name, code, titles,
		page.category, page.before, page.key, threadLimit, companyLimit, limit)
	if err != nil {
		return nil, 0, err
	}
	var announcements int
	items, err := pgx.CollectRows(rows, func(row pgx.CollectableRow) (item notificationItem, err error) {
		err = row.Scan(&item.Key, &item.Category, &item.Thread, &item.MessageID, &item.ID, &item.Title, &item.Sender, &item.Preview, &item.CreatedAt, &announcements)
		return
	})
	return items, announcements, err
}

func (s service) saveNotificationPreferences(w http.ResponseWriter, req *http.Request, _ cases.Identity) {
	var prefs notificationPreferences
	if !readJSON(w, req, &prefs) {
		return
	}
	if !validQuietHours(prefs.QuietStart, prefs.QuietEnd) {
		failure(w, http.StatusBadRequest, "请填写有效且不同的免打扰开始与结束时间")
		return
	}
	ctx := req.Context()
	_, err := s.db.Exec(ctx, `INSERT INTO workbench_notification_preferences (person_code,banner,desktop,sound,quiet_start,quiet_end)
		VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT (person_code) DO UPDATE
		SET banner=excluded.banner,desktop=excluded.desktop,sound=excluded.sound,
		    quiet_start=excluded.quiet_start,quiet_end=excluded.quiet_end`,
		accountAccess(ctx).Code, prefs.Banner, prefs.Desktop, prefs.Sound, prefs.QuietStart, prefs.QuietEnd)
	if err != nil {
		unavailable(w, "save notification preferences")
		return
	}
	reply(w, http.StatusOK, prefs)
}

func validQuietHours(start, end string) bool {
	if start == "" && end == "" {
		return true
	}
	_, startErr := time.Parse("15:04", start)
	_, endErr := time.Parse("15:04", end)
	return len(start) == 5 && len(end) == 5 && start != end && startErr == nil && endErr == nil
}

func (s service) saveChatNotificationMode(w http.ResponseWriter, req *http.Request, user cases.Identity) {
	thread, ok := s.requestedThread(w, req, user)
	if !ok {
		return
	}
	if thread.RosterOnly || thread.Kind == "system" {
		failure(w, http.StatusNotFound, "会话不存在")
		return
	}
	var input struct {
		Mode   string `json:"mode"`
		Legacy bool   `json:"legacy"`
	}
	if !readJSON(w, req, &input) {
		return
	}
	if (input.Mode != "all" && input.Mode != "mentions" && input.Mode != "mute") ||
		(input.Legacy && input.Mode != "mute") {
		failure(w, http.StatusBadRequest, "请选择有效的会话提醒方式")
		return
	}
	ctx := req.Context()
	_, err := s.db.Exec(ctx, `INSERT INTO workbench_chat_notification_mode (person_code,scope_key,thread_kind,mode)
		VALUES ($1,$2,$3,$4) ON CONFLICT (person_code,scope_key,thread_kind) DO UPDATE
		SET mode=excluded.mode WHERE NOT $5`, accountAccess(ctx).Code, thread.storage, thread.sqlKey, input.Mode, input.Legacy)
	if err != nil {
		unavailable(w, "save conversation notification mode")
		return
	}
	reply(w, http.StatusOK, map[string]bool{"saved": true})
}

func (s service) readGroupNotificationAnnouncement(w http.ResponseWriter, req *http.Request, user cases.Identity) {
	thread, ok := s.requestedThread(w, req, user)
	if !ok {
		return
	}
	id, custom := strings.CutPrefix(thread.storage, "group:")
	if !custom || thread.RosterOnly {
		failure(w, http.StatusNotFound, "会话不存在")
		return
	}
	var input struct {
		Revision time.Time `json:"revision"`
	}
	if !readJSON(w, req, &input) {
		return
	}
	if input.Revision.IsZero() {
		failure(w, http.StatusBadRequest, "请选择有效的群公告")
		return
	}
	ctx := req.Context()
	row, err := s.db.Exec(ctx, `INSERT INTO workbench_group_announcement_seen (person_code,group_id,announcement_at)
		SELECT $1,id,announcement_at FROM pilot_chat_group WHERE id=$2 AND announcement_at=$3
		ON CONFLICT (person_code,group_id) DO UPDATE SET announcement_at=greatest(workbench_group_announcement_seen.announcement_at,excluded.announcement_at)`,
		accountAccess(ctx).Code, id, input.Revision)
	if err != nil {
		unavailable(w, "save group announcement read state")
		return
	}
	if row.RowsAffected() == 0 {
		failure(w, http.StatusConflict, "群公告已更新，请刷新后查看")
		return
	}
	reply(w, http.StatusOK, map[string]bool{"read": true})
}
