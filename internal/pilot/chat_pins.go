package pilot

import (
	"errors"
	"net/http"

	"github.com/jackc/pgx/v5"

	"workbench.local/workbench/internal/cases"
)

func (s service) saveChatPin(w http.ResponseWriter, req *http.Request, user cases.Identity) {
	var input struct {
		Pinned *bool `json:"pinned"`
	}
	if !readJSON(w, req, &input) {
		return
	}
	if input.Pinned == nil {
		failure(w, http.StatusBadRequest, "请选择置顶或取消置顶")
		return
	}
	thread, err := s.resolveChatThread(req, user, false)
	switch {
	case errors.Is(err, pgx.ErrNoRows):
		failure(w, http.StatusNotFound, "会话不存在")
		return
	case err != nil:
		unavailable(w, "find chat to pin")
		return
	}

	ctx := req.Context()
	code := accountAccess(ctx).Code
	if *input.Pinned {
		_, err = s.db.Exec(ctx, `INSERT INTO workbench_chat_pin (person_code,scope_key,thread_kind)
			VALUES ($1,$2,$3) ON CONFLICT DO NOTHING`, code, thread.storage, thread.sqlKey)
	} else {
		_, err = s.db.Exec(ctx, `DELETE FROM workbench_chat_pin
			WHERE person_code=$1 AND scope_key=$2 AND thread_kind=$3`, code, thread.storage, thread.sqlKey)
	}
	if err != nil {
		unavailable(w, "save chat pin")
		return
	}
	reply(w, http.StatusOK, map[string]bool{"pinned": *input.Pinned})
}
