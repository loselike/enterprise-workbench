package pilot

import (
	"context"
	"errors"
	"net/http"
	"slices"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"

	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"

	"workbench.local/workbench/internal/authorization"
	"workbench.local/workbench/internal/cases"
)

const maxChatGroupMembers = 50

var (
	errInvalidGroupMember = errors.New("invalid group member")
	errGroupCapacity      = errors.New("group capacity reached")
)

type groupMember struct {
	Code       string `json:"code"`
	Name       string `json:"name"`
	Department string `json:"department"`
	Role       string `json:"role"`
	Active     bool   `json:"active"`
	CanAssign  bool   `json:"canAssign"`
	CanRemove  bool   `json:"canRemove"`
}

type groupManagement struct {
	Title              string        `json:"title"`
	Announcement       string        `json:"announcement"`
	AnnouncementAuthor string        `json:"announcementAuthor"`
	AnnouncementAt     *time.Time    `json:"announcementAt"`
	MembersInvite      bool          `json:"membersInvite"`
	Role               string        `json:"role"`
	CanEdit            bool          `json:"canEdit"`
	CanSetPolicy       bool          `json:"canSetPolicy"`
	CanInvite          bool          `json:"canInvite"`
	CrossInvite        bool          `json:"crossInvite"`
	InviteLimit        int           `json:"inviteLimit"`
	Members            []groupMember `json:"members"`
	id                 string
	department         string
	actor              string
	formal             bool
	imported           bool
	steward            bool
	protectedSteward   string
	policy             authorization.Group
}

func groupID(thread string) (string, bool) {
	id, found := strings.CutPrefix(thread, "group-")
	if !found {
		id, found = strings.CutPrefix(thread, "registered-")
	}
	var parsed pgtype.UUID
	return id, found && parsed.Scan(id) == nil && parsed.Valid
}

func lockGroupMembership(ctx context.Context, tx pgx.Tx, thread string) (int64, error) {
	id, ok := groupID(thread)
	if !ok {
		return 0, pgx.ErrNoRows
	}
	// Use the same group lock as invitations so the history boundary follows message order.
	var locked string
	if err := tx.QueryRow(ctx, "SELECT id::text FROM pilot_chat_group WHERE id=$1::uuid FOR UPDATE", id).Scan(&locked); err != nil {
		return 0, err
	}
	var cutoff int64
	err := tx.QueryRow(ctx, `SELECT visible_after FROM workbench_chat_group_member
	    WHERE group_id=$1::uuid AND code=$2 AND formal=$3`,
		id, accountAccess(ctx).Code, formalIdentity(ctx)).Scan(&cutoff)
	return cutoff, err
}

type groupReader interface {
	Query(context.Context, string, ...any) (pgx.Rows, error)
	QueryRow(context.Context, string, ...any) pgx.Row
}

func (s service) loadGroupManagement(ctx context.Context, db groupReader, thread string, write bool) (groupManagement, error) {
	id, ok := groupID(thread)
	if !ok {
		return groupManagement{}, pgx.ErrNoRows
	}
	actor := accountAccess(ctx)
	state := groupManagement{id: id, actor: actor.Code, formal: formalIdentity(ctx)}
	query := `SELECT coalesce(nullif(g.display_title,''),g.title), g.announcement, g.announcement_author,
	        g.announcement_at, g.members_invite, g.rtx_source_id IS NOT NULL,
	        p.department, p.system_admin, p.chat_cross_department,
	        EXISTS(SELECT 1 FROM workbench_rtx_group_member m
	               JOIN workbench_registration r ON r.source_id=m.source_user_id
	               WHERE m.source_group_id=g.rtx_source_id AND r.managed_account)
	    FROM pilot_chat_group g JOIN pilot_directory_person p ON p.code=$2 AND p.account_enabled
	    WHERE g.id=$1::uuid`
	if write {
		query += " FOR UPDATE OF g FOR SHARE OF p"
	}
	var systemAdmin, cross, managedRTX bool
	if err := db.QueryRow(ctx, query, id, actor.Code).Scan(&state.Title, &state.Announcement, &state.AnnouncementAuthor,
		&state.AnnouncementAt, &state.MembersInvite, &state.imported, &state.department, &systemAdmin, &cross, &managedRTX); err != nil {
		return state, err
	}
	state.steward = state.formal && managedRTX && systemAdmin && s.canManageRTX(actor)
	if state.formal && managedRTX {
		state.protectedSteward = s.rtxReviewerCode
	}
	err := db.QueryRow(ctx, `SELECT role FROM workbench_chat_group_roster WHERE group_id=$1::uuid
	    AND code=$2 AND active AND NOT removed AND formal=$3`, id, actor.Code, state.formal).Scan(&state.Role)
	if err != nil && !errors.Is(err, pgx.ErrNoRows) {
		return state, err
	}
	state.policy = authorization.Group{
		Role: state.Role, Steward: state.steward, MembersInvite: state.MembersInvite,
		RegisteredRoster: strings.HasPrefix(thread, "registered-"), CrossDepartment: cross,
	}
	if !state.policy.Allows(authorization.ReadGroupManagement) {
		return state, pgx.ErrNoRows
	}
	if state.Role == "" {
		state.Role = "steward"
	}
	state.CanSetPolicy = state.policy.Allows(authorization.ConfigureGroup)
	state.CanEdit = state.policy.Allows(authorization.EditGroup)
	state.CanInvite = state.policy.Allows(authorization.InviteGroupMember)
	state.CrossInvite = state.policy.Allows(authorization.InviteCrossDepartment)
	return state, nil
}

func (state groupManagement) memberPolicy(member groupMember) authorization.Group {
	facts := state.policy
	facts.Self, facts.ProtectedSteward = member.Code == state.actor, member.Code == state.protectedSteward
	facts.TargetRole, facts.TargetActive = member.Role, member.Active
	return facts
}

func groupManagementError(w http.ResponseWriter, err error) {
	switch {
	case errors.Is(err, pgx.ErrNoRows):
		failure(w, http.StatusNotFound, "群聊不存在")
	case errors.Is(err, errCommunicationForbidden):
		failure(w, http.StatusForbidden, "当前账号没有这项群管理权限")
	case errors.Is(err, errInvalidGroupMember):
		failure(w, http.StatusBadRequest, "请选择当前范围内符合要求的成员")
	case errors.Is(err, errGroupCapacity):
		failure(w, http.StatusConflict, "群成员上限为 50 人")
	default:
		unavailable(w, "manage chat group")
	}
}

func (s service) getGroupManagement(w http.ResponseWriter, req *http.Request, _ cases.Identity) {
	ctx := req.Context()
	state, err := s.loadGroupManagement(ctx, s.db, chi.URLParam(req, "thread"), false)
	if err != nil {
		groupManagementError(w, err)
		return
	}
	if state.CanInvite {
		size, err := groupSize(ctx, s.db, state.id)
		if err != nil {
			groupManagementError(w, err)
			return
		}
		state.InviteLimit = min(maxChatGroupMembers-1, max(0, maxChatGroupMembers-size))
	}
	rows, err := s.db.Query(ctx, `SELECT code,name,department,role,active FROM workbench_chat_group_roster
	    WHERE group_id=$1::uuid AND NOT removed AND ((active AND formal=$2) OR $3)
	    ORDER BY CASE role WHEN 'owner' THEN 0 WHEN 'admin' THEN 1 ELSE 2 END, code`, state.id, state.formal, state.steward)
	if err != nil {
		groupManagementError(w, err)
		return
	}
	state.Members, err = pgx.CollectRows(rows, func(row pgx.CollectableRow) (groupMember, error) {
		var member groupMember
		err := row.Scan(&member.Code, &member.Name, &member.Department, &member.Role, &member.Active)
		facts := state.memberPolicy(member)
		member.CanAssign = facts.Allows(authorization.AssignGroupRole)
		member.CanRemove = facts.Allows(authorization.RemoveGroupMember)
		return member, err
	})
	if err != nil {
		groupManagementError(w, err)
		return
	}
	reply(w, http.StatusOK, state)
}

func (s service) setGroupManagement(w http.ResponseWriter, req *http.Request, user cases.Identity) {
	var input struct {
		Title         *string `json:"title"`
		Announcement  *string `json:"announcement"`
		MembersInvite *bool   `json:"membersInvite"`
	}
	if !readJSONLimit(w, req, &input, 16384) {
		return
	}
	if input.Title == nil && input.Announcement == nil && input.MembersInvite == nil {
		failure(w, http.StatusBadRequest, "请提供要调整的群设置")
		return
	}
	if input.Title != nil {
		*input.Title = strings.TrimSpace(*input.Title)
		if *input.Title == "" || utf8.RuneCountInString(*input.Title) > 60 || strings.ContainsFunc(*input.Title, unicode.IsControl) {
			failure(w, http.StatusBadRequest, "请输入 1 至 60 字的有效群名称")
			return
		}
	}
	if input.Announcement != nil {
		*input.Announcement = strings.TrimSpace(strings.ReplaceAll(*input.Announcement, "\r\n", "\n"))
		if utf8.RuneCountInString(*input.Announcement) > 1000 || strings.ContainsFunc(*input.Announcement, func(r rune) bool {
			return unicode.IsControl(r) && r != '\n' && r != '\t'
		}) {
			failure(w, http.StatusBadRequest, "群公告最多 1000 字")
			return
		}
	}
	ctx := req.Context()
	var groupID string
	err := pgx.BeginFunc(ctx, s.db, func(tx pgx.Tx) error {
		state, err := s.loadGroupManagement(ctx, tx, chi.URLParam(req, "thread"), true)
		if err != nil {
			return err
		}
		if (input.Title != nil || input.Announcement != nil) && !state.CanEdit ||
			input.MembersInvite != nil && !state.CanSetPolicy {
			return errCommunicationForbidden
		}
		if _, err := tx.Exec(ctx, `UPDATE pilot_chat_group SET display_title=coalesce($2::text,display_title),
		    announcement=coalesce($3::text,announcement),
		    announcement_author=CASE WHEN $3::text IS NULL THEN announcement_author WHEN $3='' THEN '' ELSE $4 END,
		    announcement_at=CASE WHEN $3::text IS NULL THEN announcement_at WHEN $3='' THEN NULL ELSE clock_timestamp() END,
		    members_invite=coalesce($5::boolean,members_invite) WHERE id=$1::uuid`,
			state.id, input.Title, input.Announcement, user.Name, input.MembersInvite); err != nil {
			return err
		}
		groupID = state.id
		for _, change := range []struct {
			set    bool
			action string
		}{{input.Title != nil, "chat_group_rename"}, {input.Announcement != nil, "chat_group_announcement"}, {input.MembersInvite != nil, "chat_group_invite_policy"}} {
			if change.set {
				if err := audit(ctx, tx, user, change.action, state.id); err != nil {
					return err
				}
			}
		}
		return nil
	})
	if err != nil {
		groupManagementError(w, err)
		return
	}
	if input.Announcement != nil {
		s.publishChatUpdate("group:"+groupID, "group", 0)
	}
	reply(w, http.StatusOK, map[string]bool{"ok": true})
}

func (s service) groupInviteCandidates(w http.ResponseWriter, req *http.Request, _ cases.Identity) {
	ctx := req.Context()
	state, err := s.loadGroupManagement(ctx, s.db, chi.URLParam(req, "thread"), false)
	if err != nil {
		groupManagementError(w, err)
		return
	}
	if !state.CanInvite {
		groupManagementError(w, errCommunicationForbidden)
		return
	}
	rows, err := s.db.Query(ctx, `SELECT p.code,p.name,p.department,p.job FROM pilot_directory_person p
	    WHERE p.account_enabled AND p.code<>$1 AND ($2::boolean OR p.department=$3)
	      AND (EXISTS(SELECT 1 FROM workbench_password w WHERE w.account_code=p.code))=$4
	      AND NOT EXISTS(SELECT 1 FROM workbench_chat_group_roster r WHERE r.group_id=$5::uuid AND r.code=p.code AND NOT r.removed)
	    ORDER BY p.department,p.code`, state.actor, state.CrossInvite, state.department, state.formal, state.id)
	if err != nil {
		groupManagementError(w, err)
		return
	}
	writeGroupCandidates(w, rows, "list group invite candidates")
}

func (s service) changeGroupMembers(w http.ResponseWriter, req *http.Request, user cases.Identity) {
	var input struct {
		Action  string   `json:"action"`
		Members []string `json:"members"`
	}
	if !readJSON(w, req, &input) {
		return
	}
	if len(input.Members) == 0 || len(input.Members) >= maxChatGroupMembers ||
		(input.Action != "invite" && len(input.Members) != 1) {
		failure(w, http.StatusBadRequest, "请选择要操作的群成员")
		return
	}
	switch input.Action {
	case "invite", "remove", "promote", "demote":
	default:
		failure(w, http.StatusBadRequest, "请选择有效的群管理操作")
		return
	}
	members := slices.Compact(slices.Sorted(slices.Values(input.Members)))
	ctx := req.Context()
	err := pgx.BeginFunc(ctx, s.db, func(tx pgx.Tx) error {
		state, err := s.loadGroupManagement(ctx, tx, chi.URLParam(req, "thread"), true)
		if err != nil {
			return err
		}
		if input.Action == "invite" {
			if !state.CanInvite {
				return errCommunicationForbidden
			}
			return inviteGroupMembers(ctx, tx, user, state, members)
		}
		if (input.Action == "remove" && !state.CanEdit) || (input.Action != "remove" && !state.CanSetPolicy) {
			return errCommunicationForbidden
		}
		var member groupMember
		member.Code = members[0]
		err = tx.QueryRow(ctx, `SELECT role,active FROM workbench_chat_group_roster
		    WHERE group_id=$1::uuid AND code=$2 AND NOT removed AND (formal=$3 OR $4)`,
			state.id, member.Code, state.formal, state.steward).Scan(&member.Role, &member.Active)
		if err != nil {
			return err
		}
		remove := input.Action == "remove"
		permission := authorization.AssignGroupRole
		if remove {
			permission = authorization.RemoveGroupMember
		}
		if !state.memberPolicy(member).Allows(permission) {
			return errCommunicationForbidden
		}
		if _, err := tx.Exec(ctx, `INSERT INTO pilot_chat_group_member_policy(group_id,person_code,is_admin,removed)
		    VALUES ($1::uuid,$2,$3,$4) ON CONFLICT (group_id,person_code)
		    DO UPDATE SET is_admin=excluded.is_admin,removed=excluded.removed`,
			state.id, member.Code, input.Action == "promote", remove); err != nil {
			return err
		}
		return audit(ctx, tx, user, "chat_group_"+input.Action, state.id+"/"+member.Code)
	})
	if err != nil {
		groupManagementError(w, err)
		return
	}
	reply(w, http.StatusOK, map[string]bool{"ok": true})
}

func groupSize(ctx context.Context, db groupReader, id string) (int, error) {
	var size int
	err := db.QueryRow(ctx, "SELECT count(*) FROM workbench_chat_group_roster WHERE group_id=$1::uuid AND NOT removed", id).Scan(&size)
	return size, err
}

func inviteGroupMembers(ctx context.Context, tx pgx.Tx, user cases.Identity, state groupManagement, codes []string) error {
	size, err := groupSize(ctx, tx, state.id)
	if err != nil {
		return err
	}
	if size+len(codes) > maxChatGroupMembers {
		return errGroupCapacity
	}
	var cutoff int64
	if err := tx.QueryRow(ctx, "SELECT coalesce(max(id),0) FROM pilot_message WHERE department=$1 AND thread_key='group'",
		"group:"+state.id).Scan(&cutoff); err != nil {
		return err
	}
	for _, code := range codes {
		var department string
		err := tx.QueryRow(ctx, `SELECT p.department FROM pilot_directory_person p
		    WHERE p.code=$1 AND p.code<>$2 AND p.account_enabled AND ($3::boolean OR p.department=$4)
		      AND (EXISTS(SELECT 1 FROM workbench_password w WHERE w.account_code=p.code))=$5
		      AND NOT EXISTS(SELECT 1 FROM workbench_chat_group_roster r WHERE r.group_id=$6::uuid AND r.code=p.code AND NOT r.removed)
		    FOR SHARE OF p`, code, state.actor, state.CrossInvite, state.department, state.formal, state.id).Scan(&department)
		if errors.Is(err, pgx.ErrNoRows) {
			return errInvalidGroupMember
		}
		if err != nil {
			return err
		}
		if _, err := tx.Exec(ctx, `INSERT INTO pilot_chat_group_member(group_id,person_code)
		    SELECT $1::uuid,$2 WHERE NOT EXISTS(SELECT 1 FROM workbench_chat_group_roster WHERE group_id=$1::uuid AND code=$2)`, state.id, code); err != nil {
			return err
		}
		if _, err := tx.Exec(ctx, `INSERT INTO pilot_chat_group_member_policy(group_id,person_code,visible_after,joined_at)
		    VALUES($1::uuid,$2,$3,clock_timestamp()) ON CONFLICT(group_id,person_code)
		    DO UPDATE SET removed=false,is_admin=false,visible_after=excluded.visible_after,joined_at=excluded.joined_at`, state.id, code, cutoff); err != nil {
			return err
		}
		if !state.imported && department != state.department {
			if _, err := tx.Exec(ctx, "UPDATE pilot_chat_group SET cross_department=true WHERE id=$1::uuid", state.id); err != nil {
				return err
			}
		}
		if err := audit(ctx, tx, user, "chat_group_invite", state.id+"/"+code); err != nil {
			return err
		}
	}
	return nil
}
