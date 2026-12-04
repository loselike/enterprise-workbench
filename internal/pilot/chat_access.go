package pilot

import (
	"context"
	"net/http"
	"strings"

	"github.com/jackc/pgx/v5"

	"workbench.local/workbench/internal/authorization"
	"workbench.local/workbench/internal/cases"
)

type chatAccess struct {
	Preview         bool `json:"preview"`
	Download        bool `json:"download"`
	Watermark       bool `json:"watermark"`
	CreateGroup     bool `json:"createGroup"`
	CrossDepartment bool `json:"crossDepartment,omitempty"`
}

func (c chatAccess) allows(action authorization.ChatAction) bool {
	return (authorization.Chat{
		Preview: c.Preview, Download: c.Download, CreateGroup: c.CreateGroup, CrossDepartment: c.CrossDepartment,
	}).Allows(action)
}

func activeChatAccess(ctx context.Context, tx pgx.Tx, user cases.Identity) (string, chatAccess, error) {
	var code string
	var access chatAccess
	err := tx.QueryRow(ctx, `SELECT code,chat_preview,chat_download,chat_watermark,chat_create_group,chat_cross_department
	    FROM pilot_directory_person WHERE department=$1 AND name=$2 AND account_enabled FOR SHARE`,
		user.Department, user.Name).Scan(&code, &access.Preview, &access.Download, &access.Watermark, &access.CreateGroup, &access.CrossDepartment)
	return code, access, err
}

func (s service) ownChatAccess(w http.ResponseWriter, req *http.Request, user cases.Identity) {
	var access chatAccess
	err := s.db.QueryRow(req.Context(), `SELECT chat_preview,chat_download,chat_watermark,chat_create_group,chat_cross_department
	    FROM pilot_directory_person WHERE department=$1 AND name=$2 AND account_enabled`,
		user.Department, user.Name).Scan(&access.Preview, &access.Download, &access.Watermark, &access.CreateGroup, &access.CrossDepartment)
	switch err {
	case nil:
		reply(w, http.StatusOK, access)
	case pgx.ErrNoRows:
		rejectSignIn(w)
	default:
		unavailable(w, "read chat access")
	}
}

func (s service) setChatAccess(w http.ResponseWriter, req *http.Request, user cases.Identity) {
	var input struct {
		Target      string `json:"target"`
		Preview     *bool  `json:"preview"`
		Download    *bool  `json:"download"`
		Watermark   *bool  `json:"watermark"`
		CreateGroup *bool  `json:"createGroup"`
	}
	if !readJSON(w, req, &input) {
		return
	}
	if strings.TrimSpace(input.Target) == "" || input.Preview == nil || input.Download == nil ||
		input.Watermark == nil || input.CreateGroup == nil {
		failure(w, http.StatusBadRequest, "请选择员工并提交四项权限")
		return
	}
	s.changeCommunication(w, req, user, authorization.ManageChatAccess, func(ctx context.Context, tx pgx.Tx, _ directoryPerson) error {
		result, err := tx.Exec(ctx, `UPDATE pilot_directory_person SET chat_preview=$3,chat_download=$4,
		    chat_watermark=$5,chat_create_group=$6 WHERE code=$1 AND department=$2`, input.Target,
			user.Department, *input.Preview, *input.Download, *input.Watermark, *input.CreateGroup)
		if err != nil {
			return err
		}
		if result.RowsAffected() == 0 {
			return errInvalidDirectoryTarget
		}
		return audit(ctx, tx, user, "communication_chat_access", input.Target)
	})
}
