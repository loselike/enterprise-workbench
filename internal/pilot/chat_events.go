package pilot

import (
	"io"
	"net/http"
	"time"

	"workbench.local/workbench/internal/admin/store"
	"workbench.local/workbench/internal/cases"
	"workbench.local/workbench/internal/openim"
)

func (s service) publishChatUpdate(storage, thread string, id int64) {
	if s.chatDelivery != nil {
		s.chatDelivery.Publish(openim.Event{Target: openim.Target{Storage: storage, Thread: thread}, MessageID: id})
	}
}

func (s service) chatEvents(w http.ResponseWriter, req *http.Request, user cases.Identity) {
	thread, ok := s.requestedThread(w, req, user)
	if !ok {
		return
	}
	target := openim.Target{Storage: thread.storage, Thread: thread.sqlKey}
	events, release, ok := s.chatDelivery.Subscribe(target)
	if !ok {
		failure(w, http.StatusServiceUnavailable, "实时连接已满")
		return
	}
	defer release()

	w.Header().Set("Content-Type", "text/event-stream; charset=utf-8")
	w.Header().Set("X-Accel-Buffering", "no")
	w.Header().Set("Cache-Control", "no-store, no-transform")
	controller := http.NewResponseController(w)
	write := func(frame string) bool {
		if controller.SetWriteDeadline(time.Now().Add(15*time.Second)) != nil {
			return false
		}
		_, err := io.WriteString(w, frame)
		return err == nil && controller.Flush() == nil
	}
	if !write("event: ready\ndata: {}\n\n") {
		return
	}
	keepAlive := time.NewTicker(10 * time.Second)
	defer keepAlive.Stop()
	for {
		select {
		case <-req.Context().Done():
			return
		case <-s.chatDelivery.Done():
			return
		case <-keepAlive.C:
			if !s.activeChatSession(req, user) || !write(": ping\n\n") {
				return
			}
		case id := <-events:
			if !s.activeChatSession(req, user) {
				return
			}
			current, err := s.resolveThread(req, user)
			if err != nil || current.storage != target.Storage || current.sqlKey != target.Thread {
				return
			}
			if id > current.visibleAfter && !write("event: update\ndata: {}\n\n") {
				return
			}
		}
	}
}

func (s service) activeChatSession(req *http.Request, user cases.Identity) bool {
	query := store.New(s.db)
	if req.Header.Get("Authorization") != "" && s.formal == nil {
		account, err := loadAccount(req.Context(), query, user)
		return err == nil && account.AccountEnabled
	}
	session, err := query.AccountForSession(req.Context(), store.AccountForSessionParams{
		TokenHash: browserSessionHash(req, s.formal != nil), Formal: s.formal != nil,
	})
	return err == nil && session.AccountEnabled && !session.MustChangePassword &&
		session.Department == user.Department && session.Name == user.Name
}
