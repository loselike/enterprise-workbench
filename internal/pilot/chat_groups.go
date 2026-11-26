package pilot

import (
	"context"
	"errors"
	"net/http"
	"slices"
	"strings"
	"unicode/utf8"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"

	"workbench.local/workbench/internal/cases"
)

func (s service) groupThreads(ctx context.Context, user cases.Identity, key string) ([]chatThread, error) {
	// A private group's storage key keeps messages out of the department feed and search.
	rows, err := s.db.Query(ctx, `SELECT g.id::text,g.title,
	    array_agg(p.name ORDER BY p.code)
	    FROM pilot_chat_group g
	    JOIN pilot_chat_group_member self ON self.group_id=g.id
	    JOIN pilot_directory_person actor ON actor.code=self.person_code
	    JOIN pilot_chat_group_member member ON member.group_id=g.id
	    JOIN pilot_directory_person p ON p.code=member.person_code AND p.department=g.department
	    WHERE actor.name=$1 AND actor.department=$2 AND actor.account_enabled AND g.department=$2
	        AND ($3='' OR g.id::text=$3)
	    GROUP BY g.id ORDER BY g.created_at DESC`, user.Name, user.Department, key)
	if err != nil {
		return nil, err
	}
	return pgx.CollectRows(rows, func(row pgx.CollectableRow) (chatThread, error) {
		var id, title string
		var names []string
		if err := row.Scan(&id, &title, &names); err != nil {
			return chatThread{}, err
		}
		members := make([]cases.Identity, 0, len(names))
		for _, name := range names {
			members = append(members, cases.Identity{Name: name, Department: user.Department})
		}
		return chatThread{Key: "group-" + id, Kind: "group", Title: title, Members: members,
			CanStart: true, CanReply: true, storage: "group:" + id, sqlKey: "group"}, nil
	})
}

func (s service) createChatGroup(w http.ResponseWriter, req *http.Request, user cases.Identity) {
	var input struct {
		Title   string   `json:"title"`
		Members []string `json:"members"`
	}
	if !readJSON(w, req, &input) {
		return
	}
	title := strings.TrimSpace(input.Title)
	if title == "" || utf8.RuneCountInString(title) > 60 || strings.ContainsAny(title, "\x00\r\n") ||
		len(input.Members) == 0 || len(input.Members) > 49 {
		failure(w, http.StatusBadRequest, "请输入 1 至 60 字的群名称，并选择 1 至 49 位同部门同事")
		return
	}
	members := slices.Compact(slices.Sorted(slices.Values(input.Members)))
	ctx := req.Context()
	var id pgtype.UUID
	err := pgx.BeginFunc(ctx, s.db, func(tx pgx.Tx) error {
		code, access, err := activeChatAccess(ctx, tx, user)
		if err != nil {
			return err
		}
		if !access.CreateGroup {
			return errCommunicationForbidden
		}
		if slices.Contains(members, code) {
			return errInvalidDirectoryTarget
		}
		if err := tx.QueryRow(ctx, `INSERT INTO pilot_chat_group (department,title,created_by) VALUES ($1,$2,$3) RETURNING id`,
			user.Department, title, code).Scan(&id); err != nil {
			return err
		}
		result, err := tx.Exec(ctx, `INSERT INTO pilot_chat_group_member (group_id,person_code)
		    SELECT $1,code FROM pilot_directory_person WHERE code=ANY($2::text[]) AND department=$3 AND account_enabled
		    ORDER BY code FOR SHARE`,
			id, append(members, code), user.Department)
		if err != nil {
			return err
		}
		if result.RowsAffected() != int64(len(members)+1) {
			return errInvalidDirectoryTarget
		}
		return audit(ctx, tx, user, "chat_group_create", id.String())
	})
	switch {
	case errors.Is(err, errCommunicationForbidden), errors.Is(err, pgx.ErrNoRows):
		failure(w, http.StatusForbidden, "当前账号没有创建群聊的权限")
	case errors.Is(err, errInvalidDirectoryTarget):
		failure(w, http.StatusBadRequest, "请选择本部门在用的其他员工")
	case err != nil:
		unavailable(w, "create chat group")
	default:
		reply(w, http.StatusCreated, map[string]string{"key": "group-" + id.String()})
	}
}

func (s service) chatGroupCandidates(w http.ResponseWriter, req *http.Request, user cases.Identity) {
	type candidate struct {
		Code string `json:"code"`
		Name string `json:"name"`
		Job  string `json:"job"`
	}
	var candidates []candidate
	err := pgx.BeginFunc(req.Context(), s.db, func(tx pgx.Tx) error {
		code, access, err := activeChatAccess(req.Context(), tx, user)
		if err != nil {
			return err
		}
		if !access.CreateGroup {
			return errCommunicationForbidden
		}
		rows, err := tx.Query(req.Context(), `SELECT code,name,job FROM pilot_directory_person
		    WHERE department=$1 AND code<>$2 AND account_enabled ORDER BY code`, user.Department, code)
		if err != nil {
			return err
		}
		candidates, err = pgx.CollectRows(rows, pgx.RowToStructByPos[candidate])
		return err
	})
	switch {
	case errors.Is(err, errCommunicationForbidden), errors.Is(err, pgx.ErrNoRows):
		failure(w, http.StatusForbidden, "当前账号没有创建群聊的权限")
	case err != nil:
		unavailable(w, "list group candidates")
	default:
		reply(w, http.StatusOK, candidates)
	}
}
