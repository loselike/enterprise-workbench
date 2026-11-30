package pilot

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"log"
	"net/http"
	"slices"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5"

	"workbench.local/workbench/internal/authorization"
	"workbench.local/workbench/internal/cases"
)

type chatThread struct {
	Key             string           `json:"key"`
	Kind            string           `json:"kind"`
	Title           string           `json:"title"`
	LiveMessages    bool             `json:"liveMessages,omitempty"`
	RosterOnly      bool             `json:"rosterOnly,omitempty"`
	Imported        bool             `json:"imported,omitempty"`
	CrossDepartment bool             `json:"crossDepartment,omitempty"`
	Members         []cases.Identity `json:"members"`
	Contact         *chatContact     `json:"contact,omitempty"`
	Last            string           `json:"last"`
	LastAt          *time.Time       `json:"lastAt"`
	PinnedAt        *time.Time       `json:"pinnedAt,omitempty"`
	Unread          int              `json:"unread"`
	Mentions        int              `json:"mentions"`
	CanStart        bool             `json:"canStart"`
	CanReply        bool             `json:"canReply"`
	storage         string
	sqlKey          string
	peer            string
	visibleAfter    int64
}

type chatContact struct {
	Department string `json:"department"`
	Job        string `json:"job"`
	Extension  string `json:"extension"`
	Online     bool   `json:"online"`
}

func directThread(me, peer directoryPerson) chatThread {
	first, second := me.Code, peer.Code
	if first > second {
		first, second = second, first
	}
	key := "peer-" + peer.Code
	storage := "direct:" + first + ":" + second
	if first == "E001" && second == "E002" {
		key, storage = "direct", "direct:team-a"
	}
	return chatThread{Key: key, Kind: "direct", Title: peer.Name, peer: peer.Code, storage: storage, sqlKey: "direct",
		Members: []cases.Identity{{Name: me.Name, Department: me.Department}, {Name: peer.Name, Department: peer.Department}}}
}

func availableThreads(policies policySet, user cases.Identity, showRestricted bool) []chatThread {
	me, ok := policies.byName(user.Name)
	if !ok {
		return nil
	}
	members := make([]cases.Identity, 0)
	for _, member := range policies.people {
		if member.Department == user.Department {
			members = append(members, cases.Identity{Name: member.Name, Department: member.Department})
		}
	}
	out := []chatThread{{Key: "department", Kind: "group", Title: "部门会话", Members: members, storage: user.Department, sqlKey: "department", CanStart: true, CanReply: true}}
	for _, person := range policies.people {
		if person.Code == me.Code {
			continue
		}
		mask, _ := policies.effective(me, person)
		if mask == 0 && me.Department != person.Department && !showRestricted {
			continue
		}
		thread := directThread(me, person)
		thread.Contact = &chatContact{
			Department: person.Department, Job: person.Job, Extension: person.Extension, Online: person.Online,
		}
		thread.CanStart = mask&canStart != 0
		thread.CanReply = mask&canReply != 0
		out = append(out, thread)
	}
	return append(out, chatThread{Key: "system", Kind: "system", Title: "系统通知", Members: []cases.Identity{}, storage: user.Department, sqlKey: "system"})
}

func (s service) requestedThread(w http.ResponseWriter, req *http.Request, user cases.Identity) (chatThread, bool) {
	thread, err := s.resolveThread(req, user)
	switch {
	case errors.Is(err, pgx.ErrNoRows):
		failure(w, http.StatusNotFound, "会话不存在")
	case err != nil:
		unavailable(w, "find chat thread")
	default:
		return thread, true
	}
	return chatThread{}, false
}

func (s service) resolveThread(req *http.Request, user cases.Identity) (chatThread, error) {
	return s.resolveChatThread(req, user, true)
}

func (s service) resolveChatThread(req *http.Request, user cases.Identity, showRestricted bool) (chatThread, error) {
	policies, err := loadPolicies(req.Context(), s.db)
	if err != nil {
		return chatThread{}, err
	}
	key := chi.URLParam(req, "thread")
	if id, custom := strings.CutPrefix(key, "group-"); custom {
		if id != "" {
			groups, err := s.groupThreads(req.Context(), user, id)
			if err != nil {
				return chatThread{}, err
			}
			if len(groups) == 1 {
				return groups[0], nil
			}
		}
		return chatThread{}, pgx.ErrNoRows
	}
	for _, thread := range availableThreads(policies, user, showRestricted) {
		if thread.Key == key {
			return thread, nil
		}
	}
	return chatThread{}, pgx.ErrNoRows
}

var errInvalidReply = errors.New("invalid reply target")

const chatThreadFilter = `
    m.department = $1
    AND m.thread_key = CASE WHEN $2 = 'system' THEN 'department' ELSE $2 END
    AND ($2 <> 'system' OR m.sender = '工作台')
    AND m.id > $3::bigint`

func (s service) activeChatThreads(ctx context.Context, user cases.Identity) ([]chatThread, error) {
	policies, err := loadPolicies(ctx, s.db)
	if err != nil {
		return nil, err
	}
	groups, err := s.groupThreads(ctx, user, "")
	if err != nil {
		return nil, err
	}
	threads := append(availableThreads(policies, user, false), groups...)
	for i := range threads {
		threads[i].LiveMessages = s.chatDelivery != nil && threads[i].Kind != "system"
	}
	return threads, nil
}

func (s service) chatThreads(w http.ResponseWriter, req *http.Request, user cases.Identity) {
	ctx := req.Context()
	threads, err := s.activeChatThreads(ctx, user)
	if err != nil {
		unavailable(w, "list authorized chat threads")
		return
	}
	if err := s.loadChatSummaries(ctx, user, threads); err != nil {
		unavailable(w, "list chat summaries")
		return
	}
	if s.canManageRTX(accountAccess(ctx)) {
		rosters, err := s.managedRTXGroupRosters(ctx)
		if err != nil {
			unavailable(w, "list registered RTX groups")
			return
		}
		threads = append(threads, rosters...)
	}
	writeChatJSON(w, req, threads)
}

func (s service) loadChatSummaries(ctx context.Context, user cases.Identity, threads []chatThread) error {
	if len(threads) == 0 {
		return nil
	}
	scopes, kinds := make([]string, len(threads)), make([]string, len(threads))
	cutoffs := make([]int64, len(threads))
	for i, thread := range threads {
		scopes[i], kinds[i], cutoffs[i] = thread.storage, thread.sqlKey, thread.visibleAfter
	}
	rows, err := s.db.Query(ctx, `SELECT t.ordinality,COALESCE(latest.body,''),latest.created_at,unread.messages,unread.mentions,p.pinned_at
	FROM unnest($1::text[],$2::text[],$3::bigint[]) WITH ORDINALITY AS t(scope,kind,cutoff,ordinality)
	LEFT JOIN pilot_chat_read r ON r.department=t.scope AND r.thread_key=t.kind AND r.member=$4
	LEFT JOIN workbench_chat_pin p ON p.person_code=$5 AND p.scope_key=t.scope AND p.thread_kind=t.kind
	LEFT JOIN LATERAL (
		SELECT CASE WHEN m.body='' THEN '[附件]' ELSE m.body END AS body,m.created_at
		FROM pilot_message m WHERE m.department=t.scope
		AND m.thread_key=CASE WHEN t.kind='system' THEN 'department' ELSE t.kind END
		AND (t.kind<>'system' OR m.sender='工作台') AND m.id>t.cutoff ORDER BY m.id DESC LIMIT 1
	) latest ON true
	CROSS JOIN LATERAL (
		SELECT count(*) AS messages,count(*) FILTER (WHERE $4=ANY(m.mentions)) AS mentions
		FROM pilot_message m WHERE m.department=t.scope
		AND m.thread_key=CASE WHEN t.kind='system' THEN 'department' ELSE t.kind END
		AND (t.kind<>'system' OR m.sender='工作台') AND m.sender<>$4
		AND m.id>GREATEST(t.cutoff,COALESCE(r.through_id,0))
	) unread`, scopes, kinds, cutoffs, user.Name, accountAccess(ctx).Code)
	if err != nil {
		return err
	}
	defer rows.Close()
	for rows.Next() {
		var ordinal int
		var body string
		var at, pin *time.Time
		var unread, mentions int
		if err := rows.Scan(&ordinal, &body, &at, &unread, &mentions, &pin); err != nil {
			return err
		}
		thread := &threads[ordinal-1]
		thread.Last, thread.LastAt, thread.Unread, thread.Mentions, thread.PinnedAt = body, at, unread, mentions, pin
	}
	return rows.Err()
}

type chatMessage struct {
	ID        int64     `json:"id"`
	Sender    string    `json:"sender"`
	Body      string    `json:"body"`
	CreatedAt time.Time `json:"createdAt"`
	Mentions  []string  `json:"mentions"`
	ReadBy    int       `json:"readBy"`
	FileName  string    `json:"fileName"`
	MediaType string    `json:"mediaType"`
	FileSize  int       `json:"fileSize"`
	ReplyTo   *int64    `json:"replyTo"`
	ReplyText string    `json:"replyText"`
}

func (s service) chatMessages(w http.ResponseWriter, req *http.Request, user cases.Identity) {
	thread, ok := s.requestedThread(w, req, user)
	if !ok {
		return
	}
	params := req.URL.Query()
	before, okBefore := messageCursor(params.Get("before"), 1)
	after, okAfter := messageCursor(params.Get("after"), 0)
	until, okUntil := messageCursor(params.Get("until"), 1)
	forward := params.Has("after")
	if !okBefore || !okAfter || !okUntil || (forward && before != 0) ||
		(until != 0 && (!forward || until <= after)) {
		failure(w, http.StatusBadRequest, "聊天记录游标无效")
		return
	}
	query := `
	    SELECT m.id, m.sender, m.body, m.created_at, m.mentions,
	        (SELECT count(*) FROM pilot_chat_read r WHERE r.department = $1 AND r.thread_key = $2
	            AND r.member <> m.sender AND r.through_id >= m.id),
	        COALESCE(a.name,''), COALESCE(a.media_type,''), COALESCE(a.object_size,octet_length(a.contents),0),
	        previous.id, COALESCE(CASE WHEN previous.body='' THEN '[附件]' ELSE left(previous.body,120) END,'')
	    FROM pilot_message m LEFT JOIN pilot_chat_attachment a ON a.message_id = m.id
        LEFT JOIN pilot_message previous ON previous.id=m.reply_to AND previous.id > $3::bigint
	    WHERE ` + chatThreadFilter
	var readThrough int64
	queryArgs := []any{thread.storage, thread.sqlKey, thread.visibleAfter}
	if forward {
		query += ` AND m.id > $4::bigint AND ($5::bigint = 0 OR m.id <= $5::bigint) ORDER BY m.id LIMIT 51`
		queryArgs = append(queryArgs, after, until)
	} else {
		query += ` AND ($4::bigint = 0 OR m.id < $4::bigint) ORDER BY m.id DESC LIMIT 51`
		queryArgs = append(queryArgs, before)
		if before == 0 {
			// Read this first so a mark from another client cannot advance beyond this snapshot.
			err := s.db.QueryRow(req.Context(), `SELECT COALESCE((SELECT through_id FROM pilot_chat_read
				WHERE department=$1 AND thread_key=$2 AND member=$3), 0)`,
				thread.storage, thread.sqlKey, user.Name).Scan(&readThrough)
			if err != nil {
				unavailable(w, "list chat read position")
				return
			}
		}
	}
	rows, err := s.db.Query(req.Context(), query, queryArgs...)
	if err != nil {
		unavailable(w, "list chat messages")
		return
	}
	messages, err := pgx.CollectRows(rows, pgx.RowToStructByPos[chatMessage])
	if err != nil {
		unavailable(w, "decode chat messages")
		return
	}
	more := len(messages) > 50
	earlierUnread := !forward && before == 0 && more && messages[50].ID > readThrough
	if more {
		messages = messages[:50]
	}
	if !forward {
		slices.Reverse(messages)
	}
	if messages == nil {
		messages = []chatMessage{}
	}
	writeChatJSON(w, req, map[string]any{
		"rows": messages, "more": more, "readThrough": readThrough,
		"earlierUnread": earlierUnread, "visibleAfter": thread.visibleAfter,
	})
}

func messageCursor(raw string, minimum int64) (int64, bool) {
	if raw == "" {
		return 0, true
	}
	cursor, err := strconv.ParseInt(raw, 10, 64)
	return cursor, err == nil && cursor >= minimum
}

// The ID cursor follows commit order within a conversation. Acquire this
// before INSERT allocates an ID, including on the older department endpoint.
func lockChatTimeline(ctx context.Context, tx pgx.Tx, department, thread string) error {
	_, err := tx.Exec(ctx, "SELECT pg_advisory_xact_lock(18149003, hashtext($1 || '/' || $2))", department, thread)
	return err
}

func writeChatJSON(w http.ResponseWriter, req *http.Request, page any) {
	body, err := json.Marshal(page)
	if err != nil {
		unavailable(w, "encode chat messages")
		return
	}
	hash := sha256.Sum256(body)
	etag := `"` + hex.EncodeToString(hash[:]) + `"`
	w.Header().Set("ETag", etag)
	for _, header := range req.Header.Values("If-None-Match") {
		for _, candidate := range strings.Split(header, ",") {
			if value := strings.TrimPrefix(strings.TrimSpace(candidate), "W/"); value == etag || value == "*" {
				w.WriteHeader(http.StatusNotModified)
				return
			}
		}
	}
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	if _, err := w.Write(body); err != nil {
		log.Print("pilot response could not be written")
	}
}

func (s service) postChat(w http.ResponseWriter, req *http.Request, user cases.Identity) {
	thread, ok := s.requestedThread(w, req, user)
	if !ok {
		return
	}
	if thread.Kind == "system" {
		failure(w, http.StatusForbidden, "系统通知为只读会话")
		return
	}
	requestKey := req.Header.Get("Idempotency-Key")
	if keys := req.Header.Values("Idempotency-Key"); len(keys) > 1 || (len(keys) == 1 && requestKey == "") ||
		len(requestKey) > 128 || strings.ContainsFunc(requestKey, func(r rune) bool { return r <= ' ' || r > '~' || r == ',' }) {
		failure(w, http.StatusBadRequest, "消息发送标识无效")
		return
	}
	req.Body = http.MaxBytesReader(w, req.Body, fileLimit+(64<<10))
	if err := req.ParseMultipartForm(fileLimit + (64 << 10)); err != nil {
		failure(w, http.StatusBadRequest, "请检查消息，附件上限为 5 MB")
		return
	}
	defer req.MultipartForm.RemoveAll()
	body := strings.TrimSpace(req.FormValue("body"))
	var replyTo *int64
	if raw := req.FormValue("replyTo"); raw != "" {
		id, err := strconv.ParseInt(raw, 10, 64)
		if err != nil || id < 1 {
			failure(w, http.StatusBadRequest, "回复引用无效")
			return
		}
		replyTo = &id
	}
	if !utf8.ValidString(body) || utf8.RuneCountInString(body) > 1000 || strings.ContainsRune(body, 0) {
		failure(w, http.StatusBadRequest, "消息最多 1000 个字符")
		return
	}
	mentions := make([]string, 0, len(thread.Members))
	for _, member := range req.MultipartForm.Value["mention"] {
		if member == user.Name || !slices.ContainsFunc(thread.Members, func(candidate cases.Identity) bool { return member == candidate.Name }) {
			failure(w, http.StatusBadRequest, "请选择当前会话中的其他成员")
			return
		}
		if !slices.Contains(mentions, member) {
			mentions = append(mentions, member)
		}
	}
	file, header, err := req.FormFile("file")
	var contents []byte
	var name, media string
	switch {
	case err == nil:
		defer file.Close()
		name = header.Filename
		contents, err = io.ReadAll(io.LimitReader(file, fileLimit+1))
		if err != nil || !validFilename(name) || len(contents) == 0 || len(contents) > fileLimit {
			failure(w, http.StatusBadRequest, "请检查附件名称或文件大小")
			return
		}
		media = http.DetectContentType(contents)
	case !errors.Is(err, http.ErrMissingFile):
		failure(w, http.StatusBadRequest, "附件读取失败")
		return
	}
	if body == "" && len(contents) == 0 && len(mentions) == 0 {
		failure(w, http.StatusBadRequest, "请填写消息或选择附件")
		return
	}
	if body == "" && len(mentions) > 0 {
		body = "@" + strings.Join(mentions, " @")
	}
	if thread.Kind == "direct" && replyTo == nil && !thread.CanStart {
		failure(w, http.StatusForbidden, "当前规则不允许主动发起，请选择对方的已有消息回复")
		return
	}
	result := chatMessage{Sender: user.Name, Body: body, Mentions: mentions, FileName: name, MediaType: media, FileSize: len(contents), ReplyTo: replyTo}
	ctx := req.Context()
	var requestDigest []byte
	var requestSender string
	if requestKey != "" {
		payload, _ := json.Marshal(struct {
			Body     string
			Mentions []string
			ReplyTo  *int64
			FileName string
			FileHash [32]byte
		}{body, mentions, replyTo, name, sha256.Sum256(contents)})
		digest := sha256.Sum256(payload)
		requestDigest, requestSender = digest[:], accountAccess(ctx).Code
	}
	stored := fileContent{Bytes: contents}
	if len(contents) > 0 && (s.filesConfig.mounted != nil || s.filesConfig.bucket != nil) {
		select {
		case s.filesConfig.slots <- struct{}{}:
			defer func() { <-s.filesConfig.slots }()
		default:
			w.Header().Set("Retry-After", "15")
			failure(w, http.StatusTooManyRequests, "当前上传较多，请稍后重试")
			return
		}
		stored, err = s.stageFileObject(ctx, bytes.NewReader(contents), int64(len(contents)))
		if err != nil {
			unavailable(w, "stage chat attachment")
			return
		}
		defer s.expireUncommittedFileObject(ctx, stored.Object)
	}
	replayed := false
	errRequestConflict := errors.New("chat send request conflict")
	err = pgx.BeginFunc(ctx, s.db, func(tx pgx.Tx) error {
		if _, err := tx.Exec(ctx, "SELECT pg_advisory_xact_lock_shared($1)", policyLock); err != nil {
			return err
		}
		if thread.sqlKey == "group" {
			cutoff, err := lockGroupMembership(ctx, tx, thread.Key)
			if err != nil {
				return err
			}
			thread.visibleAfter = cutoff
			if len(mentions) != 0 {
				var count int
				if err := tx.QueryRow(ctx, `SELECT count(*) FROM workbench_chat_group_member
				    WHERE group_id=$1::uuid AND formal=$2 AND name=ANY($3::text[])`,
					strings.TrimPrefix(thread.Key, "group-"), formalIdentity(ctx), mentions).Scan(&count); err != nil {
					return err
				}
				if count != len(mentions) {
					return errInvalidGroupMember
				}
			}
		}
		if replyTo != nil {
			var sender string
			err := tx.QueryRow(ctx, `SELECT sender,CASE WHEN body='' THEN '[附件]' ELSE left(body,120) END
			    FROM pilot_message WHERE id=$1 AND department=$2 AND thread_key=$3 AND id > $4`, *replyTo, thread.storage, thread.sqlKey, thread.visibleAfter).
				Scan(&sender, &result.ReplyText)
			if errors.Is(err, pgx.ErrNoRows) || sender == user.Name {
				return errInvalidReply
			}
			if err != nil {
				return err
			}
		}
		if thread.Kind == "direct" {
			policies, err := loadPolicies(ctx, tx)
			if err != nil {
				return err
			}
			me, ok := policies.byName(user.Name)
			peer, found := policies.byCode(thread.peer)
			if !ok || !found {
				return errCommunicationForbidden
			}
			mask, _ := policies.effective(me, peer)
			permission := authorization.InitiateDirectChat
			if replyTo != nil {
				permission = authorization.ReplyToDirectChat
			}
			facts := authorization.Chat{Initiate: mask&canStart != 0, Reply: mask&canReply != 0}
			if !facts.Allows(permission) {
				return errCommunicationForbidden
			}
		}
		if requestKey != "" {
			// Serialize retries before publishing a message or making an attachment visible.
			if _, err := tx.Exec(ctx, "SELECT pg_advisory_xact_lock(18149002, hashtext($1))", requestKey); err != nil {
				return err
			}
			var previousDigest []byte
			err := tx.QueryRow(ctx, `SELECT id, created_at, client_request_digest FROM pilot_message
			    WHERE department=$1 AND thread_key=$2 AND client_request_sender=$3 AND client_request_key=$4`,
				thread.storage, thread.sqlKey, requestSender, requestKey).Scan(&result.ID, &result.CreatedAt, &previousDigest)
			if err == nil {
				if result.ID <= thread.visibleAfter || !bytes.Equal(requestDigest, previousDigest) {
					return errRequestConflict
				}
				replayed = true
				return nil
			}
			if !errors.Is(err, pgx.ErrNoRows) {
				return err
			}
		}
		if len(contents) != 0 {
			if err := s.checkDepartmentChatQuota(ctx, tx, user.Department, int64(len(contents))); err != nil {
				return err
			}
			if stored.Object != "" {
				if err := s.recheckUploadAccount(req, tx, user); err != nil {
					return err
				}
				if err := consumeFileObject(ctx, tx, stored.Object); err != nil {
					return err
				}
			}
		}
		if err := lockChatTimeline(ctx, tx, thread.storage, thread.sqlKey); err != nil {
			return err
		}
		if err := tx.QueryRow(ctx, `
		    INSERT INTO pilot_message (department, thread_key, sender, body, mentions, reply_to,
		        client_request_key, client_request_digest, client_request_sender)
		    VALUES ($1,$2,$3,$4,$5,$6,NULLIF($7,''),$8,NULLIF($9,''))
		    RETURNING id, created_at`, thread.storage, thread.sqlKey, user.Name, body, mentions, replyTo, requestKey, requestDigest, requestSender).
			Scan(&result.ID, &result.CreatedAt); err != nil {
			return err
		}
		if len(contents) != 0 {
			if _, err := tx.Exec(ctx, `INSERT INTO pilot_chat_attachment (message_id,name,media_type,contents,object_key,object_size,quota_department)
				VALUES ($1,$2,$3,$4,NULLIF($5,''),NULLIF($6,0),$7)`, result.ID, name, media, stored.Bytes, stored.Object, stored.Size, user.Department); err != nil {
				return err
			}
			return audit(ctx, tx, user, "chat_attachment_send", strconv.FormatInt(result.ID, 10))
		}
		return nil
	})
	switch {
	case errors.Is(err, errCommunicationForbidden):
		if replyTo != nil {
			failure(w, http.StatusForbidden, "当前规则不允许回复此会话")
		} else {
			failure(w, http.StatusForbidden, "当前规则不允许主动发起，请选择对方的已有消息回复")
		}
	case errors.Is(err, pgx.ErrNoRows):
		failure(w, http.StatusNotFound, "会话不存在")
	case errors.Is(err, errInvalidGroupMember):
		failure(w, http.StatusBadRequest, "请选择当前会话中的其他成员")
	case errors.Is(err, errInvalidReply):
		failure(w, http.StatusBadRequest, "只能回复本会话中其他成员的已有消息")
	case errors.Is(err, errQuota):
		failure(w, http.StatusConflict, "发送者所在部门的会话附件已达到容量上限")
	case errors.Is(err, errFileScope):
		failure(w, http.StatusForbidden, "当前账号没有操作权限")
	case errors.Is(err, errRequestConflict):
		failure(w, http.StatusConflict, "此发送标识已用于其他消息，请重新发起发送")
	case err != nil:
		unavailable(w, "send chat message")
	case replayed:
		reply(w, http.StatusOK, result)
	default:
		s.publishChatUpdate(thread.storage, thread.sqlKey, result.ID)
		reply(w, http.StatusCreated, result)
	}
}

func (s service) readChat(w http.ResponseWriter, req *http.Request, user cases.Identity) {
	thread, ok := s.requestedThread(w, req, user)
	if !ok {
		return
	}
	var input struct {
		Through int64 `json:"through"`
	}
	if !readJSON(w, req, &input) {
		return
	}
	query := `INSERT INTO pilot_chat_read (department, thread_key, member, through_id)
	    SELECT $1, $2, $4, m.id FROM pilot_message m WHERE ` + chatThreadFilter + ` AND m.id = $5
	    ON CONFLICT (department, thread_key, member) DO UPDATE
	    SET through_id = GREATEST(pilot_chat_read.through_id, EXCLUDED.through_id)`
	result, err := s.db.Exec(req.Context(), query, thread.storage, thread.sqlKey, thread.visibleAfter, user.Name, input.Through)
	switch {
	case err != nil:
		unavailable(w, "mark chat read")
	case result.RowsAffected() == 0:
		failure(w, http.StatusNotFound, "消息不存在")
	default:
		reply(w, http.StatusOK, map[string]bool{"ok": true})
	}
}
