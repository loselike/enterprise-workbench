package pilot

import (
	"net/http"
	"slices"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/jackc/pgx/v5/pgtype"

	"workbench.local/workbench/internal/cases"
	"workbench.local/workbench/internal/pilot/chatstore"
)

type chatHistoryItem struct {
	ID        int64     `json:"id"`
	Sender    string    `json:"sender"`
	CreatedAt time.Time `json:"createdAt"`
	Snippet   string    `json:"snippet"`
	FileName  string    `json:"fileName"`
	FileSize  int32     `json:"fileSize"`
	FileKind  string    `json:"fileKind"`
}

func (thread chatThread) messageThreadKey() string {
	if thread.sqlKey == "system" {
		return "department"
	}
	return thread.sqlKey
}

func (s service) chatHistory(w http.ResponseWriter, req *http.Request, user cases.Identity) {
	thread, ok := s.requestedThread(w, req, user)
	if !ok {
		return
	}
	query := req.URL.Query()
	files := query.Get("view") == "files"
	if view := query.Get("view"); view != "" && view != "messages" && !files {
		failure(w, http.StatusBadRequest, "聊天记录视图无效")
		return
	}
	kind := query.Get("type")
	switch kind {
	case "":
	case "image", "pdf", "document", "sheet", "presentation", "media", "archive", "other":
		if files {
			break
		}
		fallthrough
	default:
		failure(w, http.StatusBadRequest, "文件类型无效")
		return
	}
	keyword := strings.TrimSpace(query.Get("q"))
	if !utf8.ValidString(keyword) || strings.ContainsRune(keyword, 0) || utf8.RuneCountInString(keyword) > 120 {
		failure(w, http.StatusBadRequest, "请输入 120 字以内的有效关键词")
		return
	}
	sender := strings.TrimSpace(query.Get("sender"))
	if !utf8.ValidString(sender) || strings.ContainsRune(sender, 0) || utf8.RuneCountInString(sender) > 120 {
		failure(w, http.StatusBadRequest, "请输入 120 字以内的有效发送人")
		return
	}
	var from, until pgtype.Timestamptz
	for _, bound := range []struct {
		key string
		at  *pgtype.Timestamptz
	}{{"from", &from}, {"to", &until}} {
		if raw := query.Get(bound.key); raw != "" {
			at, err := time.ParseInLocation(time.DateOnly, raw, ruleTimeZone)
			if err != nil || at.Year() < 1900 || at.Format(time.DateOnly) != raw {
				failure(w, http.StatusBadRequest, "请输入有效的聊天记录日期")
				return
			}
			if bound.key == "to" {
				at = at.AddDate(0, 0, 1)
			}
			*bound.at = pgtype.Timestamptz{Time: at, Valid: true}
		}
	}
	if from.Valid && until.Valid && !from.Time.Before(until.Time) {
		failure(w, http.StatusBadRequest, "开始日期不得晚于结束日期")
		return
	}
	var before int64
	if raw := query.Get("before"); raw != "" {
		var err error
		before, err = strconv.ParseInt(raw, 10, 64)
		if err != nil || before < 1 {
			failure(w, http.StatusBadRequest, "聊天记录游标无效")
			return
		}
	}
	rows, err := chatstore.New(s.db).SearchHistory(req.Context(), chatstore.SearchHistoryParams{
		Scope: thread.storage, Thread: thread.messageThreadKey(), OnlySystem: thread.sqlKey == "system", VisibleAfter: thread.visibleAfter,
		FilesOnly: files, FileKind: kind, Keyword: keyword, BeforeID: before,
		SenderFilter: sender, SentFrom: from, SentUntil: until,
	})
	if err != nil {
		unavailable(w, "search chat history")
		return
	}

	const pageSize = 20
	var nextBefore *int64
	if len(rows) > pageSize {
		nextBefore = &rows[pageSize-1].ID
		rows = rows[:pageSize]
	}
	items := make([]chatHistoryItem, 0, len(rows))
	for _, row := range rows {
		items = append(items, chatHistoryItem{
			ID: row.ID, Sender: row.Sender, CreatedAt: row.CreatedAt.Time, Snippet: row.Snippet,
			FileName: row.FileName, FileSize: row.FileSize, FileKind: row.FileKind,
		})
	}
	reply(w, http.StatusOK, map[string]any{"rows": items, "nextBefore": nextBefore})
}

func (s service) chatMessageContext(w http.ResponseWriter, req *http.Request, user cases.Identity) {
	thread, ok := s.requestedThread(w, req, user)
	if !ok {
		return
	}
	id, err := strconv.ParseInt(req.URL.Query().Get("message"), 10, 64)
	if err != nil || id < 1 {
		failure(w, http.StatusBadRequest, "消息编号无效")
		return
	}
	rows, err := chatstore.New(s.db).MessageContext(req.Context(), chatstore.MessageContextParams{
		Scope: thread.storage, Thread: thread.messageThreadKey(), OnlySystem: thread.sqlKey == "system", VisibleAfter: thread.visibleAfter,
		ReadKey: thread.sqlKey, AnchorID: id,
	})
	if err != nil {
		unavailable(w, "load chat message context")
		return
	}
	anchor := slices.IndexFunc(rows, func(row chatstore.MessageContextRow) bool { return row.ID == id })
	if anchor < 0 {
		failure(w, http.StatusNotFound, "当前会话中找不到这条消息")
		return
	}
	more := anchor > 24
	if more {
		rows = rows[anchor-24:]
	}
	messages := make([]chatMessage, 0, len(rows))
	for _, row := range rows {
		message := chatMessage{
			ID: row.ID, Sender: row.Sender, Body: row.Body, CreatedAt: row.CreatedAt.Time, Mentions: row.Mentions,
			ReadBy: int(row.ReadBy), FileName: row.FileName, MediaType: row.MediaType, FileSize: int(row.FileSize), ReplyText: row.ReplyText,
		}
		if row.ReplyTo.Valid {
			message.ReplyTo = &row.ReplyTo.Int64
		}
		messages = append(messages, message)
	}
	reply(w, http.StatusOK, map[string]any{"rows": messages, "more": more})
}
