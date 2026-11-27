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

	"workbench.local/workbench/internal/authorization"
	"workbench.local/workbench/internal/cases"
	"workbench.local/workbench/internal/pilot/chatstore"
)

func (s service) groupThreads(ctx context.Context, user cases.Identity, key string) ([]chatThread, error) {
	return groupThreads(ctx, user, key, chatstore.New(s.db))
}

func groupThreads(ctx context.Context, user cases.Identity, key string, queries *chatstore.Queries) ([]chatThread, error) {
	rows, err := queries.GroupThreads(ctx, chatstore.GroupThreadsParams{
		AccountCode: accountAccess(ctx).Code,
		Department:  pgtype.Text{String: user.Department, Valid: true},
		Formal:      formalIdentity(ctx), GroupID: key,
	})
	if err != nil {
		return nil, err
	}
	threads := make([]chatThread, 0, len(rows))
	for _, row := range rows {
		members := make([]cases.Identity, len(row.Names))
		for i, name := range row.Names {
			members[i] = cases.Identity{Name: name, Department: row.Departments[i]}
		}
		// The group scope keeps messages out of department feeds.
		threads = append(threads, chatThread{Key: "group-" + row.ID, Kind: "group", Title: row.Title, Members: members,
			Imported: row.RtxSourceID.Valid, CrossDepartment: row.CrossDepartment || row.RtxSourceID.Valid, visibleAfter: row.VisibleAfter, CanStart: true, CanReply: true, storage: "group:" + row.ID, sqlKey: "group"})
	}
	return threads, nil
}

func (s service) managedRTXGroupRosters(ctx context.Context) ([]chatThread, error) {
	rows, err := chatstore.New(s.db).ManagedRTXGroupRosters(ctx)
	if err != nil {
		return nil, err
	}
	result := make([]chatThread, 0, len(rows))
	for _, row := range rows {
		members := make([]cases.Identity, len(row.Names))
		for i, name := range row.Names {
			members[i] = cases.Identity{Name: name, Department: row.Departments[i]}
		}
		// A roster key cannot be used to access any chat, history or attachment route.
		result = append(result, chatThread{Key: "registered-" + row.ID, Kind: "group", Title: row.Title,
			Members: members, Imported: true, CrossDepartment: true, RosterOnly: true})
	}
	return result, nil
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
		failure(w, http.StatusBadRequest, "请输入 1 至 60 字的群名称，并选择 1 至 49 位符合范围的同事")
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
		if !access.allows(authorization.CreateGroup) {
			return errCommunicationForbidden
		}
		crossDepartment := access.allows(authorization.CreateCrossDepartmentGroup)
		if slices.Contains(members, code) {
			return errInvalidDirectoryTarget
		}
		if err := tx.QueryRow(ctx, `INSERT INTO pilot_chat_group (department,title,created_by) VALUES ($1,$2,$3) RETURNING id`,
			user.Department, title, code).Scan(&id); err != nil {
			return err
		}
		result, err := tx.Exec(ctx, `INSERT INTO pilot_chat_group_member (group_id,person_code)
		    SELECT $1,p.code FROM pilot_directory_person p WHERE p.code=ANY($2::text[]) AND (p.department=$3 OR $5::boolean) AND p.account_enabled
		    AND (EXISTS (SELECT 1 FROM workbench_password w WHERE w.account_code=p.code)) = $4
		    ORDER BY p.code FOR SHARE OF p`,
			id, append(members, code), user.Department, formalIdentity(ctx), crossDepartment)
		if err != nil {
			return err
		}
		if result.RowsAffected() != int64(len(members)+1) {
			return errInvalidDirectoryTarget
		}
		if crossDepartment {
			if _, err := tx.Exec(ctx, `UPDATE pilot_chat_group g SET cross_department=true WHERE g.id=$1
			    AND EXISTS(SELECT 1 FROM pilot_chat_group_member m JOIN pilot_directory_person p ON p.code=m.person_code
			               WHERE m.group_id=g.id AND p.department<>g.department)`, id); err != nil {
				return err
			}
		}
		return audit(ctx, tx, user, "chat_group_create", id.String())
	})
	switch {
	case errors.Is(err, errCommunicationForbidden), errors.Is(err, pgx.ErrNoRows):
		failure(w, http.StatusForbidden, "当前账号没有创建群聊的权限")
	case errors.Is(err, errInvalidDirectoryTarget):
		failure(w, http.StatusBadRequest, "请选择授权范围内已启用的其他员工")
	case err != nil:
		unavailable(w, "create chat group")
	default:
		reply(w, http.StatusCreated, map[string]string{"key": "group-" + id.String()})
	}
}

func (s service) chatGroupCandidates(w http.ResponseWriter, req *http.Request, user cases.Identity) {
	var candidates []groupCandidate
	err := pgx.BeginFunc(req.Context(), s.db, func(tx pgx.Tx) error {
		code, access, err := activeChatAccess(req.Context(), tx, user)
		if err != nil {
			return err
		}
		if !access.allows(authorization.CreateGroup) {
			return errCommunicationForbidden
		}
		rows, err := tx.Query(req.Context(), `SELECT p.code,p.name,p.department,p.job FROM pilot_directory_person p
		    WHERE (p.department=$1 OR $4::boolean) AND p.code<>$2 AND p.account_enabled
		    AND (EXISTS (SELECT 1 FROM workbench_password w WHERE w.account_code=p.code)) = $3
		    ORDER BY p.code`, user.Department, code, formalIdentity(req.Context()), access.allows(authorization.CreateCrossDepartmentGroup))
		if err != nil {
			return err
		}
		candidates, err = pgx.CollectRows(rows, pgx.RowToStructByPos[groupCandidate])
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

type groupCandidate struct {
	Code       string `json:"code"`
	Name       string `json:"name"`
	Department string `json:"department"`
	Job        string `json:"job"`
}

func writeGroupCandidates(w http.ResponseWriter, rows pgx.Rows, operation string) {
	candidates, err := pgx.CollectRows(rows, pgx.RowToStructByPos[groupCandidate])
	if err != nil {
		unavailable(w, operation)
		return
	}
	reply(w, http.StatusOK, candidates)
}
