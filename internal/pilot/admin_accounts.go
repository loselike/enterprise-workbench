package pilot

import (
	"encoding/json"
	"errors"
	"net/http"
	"slices"
	"strings"
	"unicode"
	"unicode/utf8"

	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgtype"

	"workbench.local/workbench/internal/admin/store"
	"workbench.local/workbench/internal/authorization"
	"workbench.local/workbench/internal/cases"
	"workbench.local/workbench/internal/identity"
)

const adminPageSize = 12

func readAdminPageSize(w http.ResponseWriter, req *http.Request) (int32, bool) {
	switch req.URL.Query().Get("size") {
	case "10":
		return 10, true
	case "", "12":
		return adminPageSize, true
	case "20":
		return 20, true
	case "50":
		return 50, true
	default:
		failure(w, http.StatusBadRequest, "请选择有效的每页条数")
		return 0, false
	}
}

type accountState struct {
	Enabled bool     `json:"enabled"`
	Roles   []string `json:"roles"`
}

type accountPermission struct {
	ID     string `json:"id"`
	Label  string `json:"label"`
	Source string `json:"source"`
	Scope  string `json:"scope"`
	State  string `json:"state"`
}

type managedAccount struct {
	Code                      string              `json:"code"`
	Name                      string              `json:"name"`
	Department                string              `json:"department"`
	Login                     string              `json:"login,omitempty"`
	CrossDepartmentChat       bool                `json:"crossDepartmentChat"`
	CanSetCrossDepartmentChat bool                `json:"canSetCrossDepartmentChat"`
	NeedsCredentials          bool                `json:"needsCredentials,omitempty"`
	Job                       string              `json:"job"`
	Revision                  int32               `json:"revision"`
	SystemAdmin               bool                `json:"systemAdmin"`
	AuditReader               bool                `json:"auditReader"`
	Editable                  bool                `json:"editable"`
	Permissions               []accountPermission `json:"permissions,omitempty"`
	accountState
}

func accountTargetPolicy(actor store.AccountAccessRow, code string, systemAdmin bool) authorization.Account {
	facts := accountPolicy(actor)
	facts.SameAccount = actor.Code == code
	facts.TargetSystemAdmin = systemAdmin
	return facts
}

func accountView(row store.ListManagedAccountsRow, actor store.AccountAccessRow) managedAccount {
	roles := []string{}
	if row.CommunicationAdmin {
		roles = append(roles, "communication")
	}
	if row.PerformanceRuleAdmin {
		roles = append(roles, "performanceRules")
	}
	if row.PerformanceSettlementAdmin {
		roles = append(roles, "settlement")
	}
	if row.CaseAssignee {
		roles = append(roles, "caseAssignee")
	}
	roles = append(roles, row.BusinessPermissions...)
	facts := accountTargetPolicy(actor, row.Code, row.SystemAdmin)
	return managedAccount{
		Code: row.Code, Name: row.Name, Department: row.Department, Login: row.Login, NeedsCredentials: row.NeedsCredentials,
		Job: row.Job, Revision: row.AccountRevision,
		SystemAdmin: row.SystemAdmin, AuditReader: row.AuditReader,
		CrossDepartmentChat:       row.ChatCrossDepartment,
		CanSetCrossDepartmentChat: facts.Allows(authorization.GrantCrossDepartment),
		Editable:                  facts.Allows(authorization.EditAccount),
		accountState:              accountState{Enabled: row.AccountEnabled, Roles: roles},
	}
}

func (s service) listAdminAccounts(w http.ResponseWriter, req *http.Request, user cases.Identity) {
	account := accountAccess(req.Context())
	if !accountPolicy(account).Allows(authorization.ManageAccounts) {
		failure(w, http.StatusForbidden, "账号管理仅向本部门系统管理员开放")
		return
	}
	size, ok := readAdminPageSize(w, req)
	if !ok {
		return
	}
	offset, ok := assignmentPage(w, req, size)
	if !ok {
		return
	}
	query := req.URL.Query()
	keyword := strings.TrimSpace(query.Get("q"))
	role := query.Get("role")
	if _, ok := roleDefinition(role); role != "" && !ok {
		failure(w, http.StatusBadRequest, "请选择有效的角色")
		return
	}
	var enabled pgtype.Bool
	status := query.Get("status")
	switch status {
	case "enabled":
		enabled = pgtype.Bool{Bool: true, Valid: true}
	case "disabled", "pending":
		enabled = pgtype.Bool{Bool: false, Valid: true}
	case "":
	default:
		failure(w, http.StatusBadRequest, "请选择有效的账号状态")
		return
	}
	if len(keyword) > 160 {
		failure(w, http.StatusBadRequest, "请缩短搜索条件")
		return
	}
	rows, err := store.New(s.db).ListManagedAccounts(req.Context(), store.ListManagedAccountsParams{
		Department: user.Department, AllowRtx: s.canManageRTX(account), Enabled: enabled, Keyword: keyword, Role: role,
		OnlyPending: status == "pending", StartAt: offset, MaxRows: size + 1,
	})
	if err != nil {
		unavailable(w, "list managed accounts")
		return
	}
	items := make([]managedAccount, 0, min(int(size), len(rows)))
	for _, row := range rows[:min(int(size), len(rows))] {
		item := accountView(row, account)
		item.Permissions = s.managedAccountPermissions(row)
		items = append(items, item)
	}
	reply(w, http.StatusOK, map[string]any{"items": items, "hasNext": len(rows) > int(size)})
}

func (s service) managedAccountPermissions(row store.ListManagedAccountsRow) []accountPermission {
	department := "本部门"
	facts := authorization.Account{
		Enabled: row.AccountEnabled, SystemAdmin: row.SystemAdmin, AuditReader: row.AuditReader,
		Department: row.Department, TargetDepartment: row.Department,
		Formal: s.formal != nil, ConfiguredReviewer: s.rtxReviewerCode != "" && s.rtxReviewerCode == row.Code,
		AnnouncementPublisher: s.announcementPublisherCode != "" && s.announcementPublisherCode == row.Code,
		CommunicationAdmin:    row.CommunicationAdmin, RuleAdmin: row.PerformanceRuleAdmin,
		SettlementAdmin: row.PerformanceSettlementAdmin,
	}
	canSignIn := row.AccountEnabled && (!facts.Formal || row.HasCredentials)
	facts.Enabled = canSignIn
	status := func(granted, allowed bool) string {
		switch {
		case !granted:
			return "未授权"
		case !canSignIn:
			return "暂未生效"
		case allowed:
			return "生效"
		default:
			return "需满足业务条件"
		}
	}
	accountScope := department
	if facts.Formal && facts.ConfiguredReviewer {
		accountScope = "本部门及腾讯通登记账号"
	}
	superAdmin := facts.Formal && row.SystemAdmin && s.superAdminCode != "" && s.superAdminCode == row.Code
	facts.SuperAdmin = superAdmin
	performanceScope, ruleSource, settlementSource := department, "业绩规则管理员角色", "佣金结算管理员角色"
	if superAdmin {
		performanceScope, ruleSource, settlementSource = "所有可选部门", "最高管理员授权", "最高管理员授权"
	}
	communicationScope := department
	if row.SystemAdmin {
		communicationScope = "企业单聊规则及指定部门"
	}
	permissions := []accountPermission{
		{"accounts", "账号管理", "系统管理员角色", accountScope, status(row.SystemAdmin, facts.Allows(authorization.ManageAccounts))},
		{"audit", "审计日志", "审计查看员角色", department, status(row.AuditReader, facts.Allows(authorization.ReadAudit))},
		{"communication", "通信规则", "系统管理员或通信管理员角色", communicationScope, status(row.SystemAdmin || row.CommunicationAdmin, facts.Allows(authorization.ManageCommunication))},
		{"performanceRules", "业绩规则", ruleSource, performanceScope, status(row.PerformanceRuleAdmin || superAdmin, facts.Allows(authorization.ManagePerformanceRules))},
		{"settlement", "业绩导入与结算", settlementSource, performanceScope, status(row.PerformanceSettlementAdmin || superAdmin, facts.Allows(authorization.ManageSettlements))},
		{"caseAssignee", "分案候选", "案件经办人角色", department, status(row.CaseAssignee, facts.Formal && canSignIn)},
		{"crossChat", "跨部门拉群", "单独授权", "同时需要建群权限或该群邀请权限", status(row.ChatCrossDepartment, false)},
		{"postAnnouncements", "发布公司公告", "系统管理员角色与指定发布账号", "全体员工", status(row.SystemAdmin && (!facts.Formal || facts.AnnouncementPublisher), facts.Allows(authorization.PublishAnnouncement))},
	}
	for _, role := range adminRoles {
		switch role.ID {
		case caseImportPermission, caseAssignPermission, caseReassignPermission:
			granted := row.SystemAdmin || slices.Contains(row.BusinessPermissions, role.ID)
			allowed := granted && (role.ID != caseReassignPermission || row.SystemAdmin || slices.Contains(row.BusinessPermissions, caseAssignPermission))
			permissions = append(permissions, accountPermission{role.ID, role.Name, "案件业务授权", department, status(granted, allowed)})
		case cpmsImportPermission, cpmsWithdrawPermission, performanceDetailPermission, performanceExportPermission:
			granted := superAdmin || slices.Contains(row.BusinessPermissions, role.ID)
			scope := department
			if superAdmin {
				scope = performanceScope
			}
			permissions = append(permissions, accountPermission{role.ID, role.Name, "业绩业务授权", scope, status(granted, granted)})
		}
	}
	return permissions
}

var (
	errAccountProtected  = errors.New("protected account")
	errAccountRevision   = errors.New("account changed")
	errAccountPrivilege  = errors.New("account administration required")
	errActivationProfile = errors.New("activation profile required or unexpected")
)

type rtxActivation struct {
	Name       string `json:"name"`
	Department string `json:"department"`
	Username   string `json:"username"`
	Password   string `json:"password"`
}

func validActivationField(value string, max int) bool {
	return value != "" && utf8.RuneCountInString(value) <= max && !strings.ContainsFunc(value, unicode.IsControl)
}

func (s service) updateAdminAccount(w http.ResponseWriter, req *http.Request, user cases.Identity) {
	ctx := req.Context()
	if !accountPolicy(accountAccess(ctx)).Allows(authorization.ManageAccounts) {
		failure(w, http.StatusForbidden, "账号管理仅向本部门系统管理员开放")
		return
	}
	var body struct {
		Enabled    *bool          `json:"enabled"`
		Roles      *[]string      `json:"roles"`
		Revision   int32          `json:"revision"`
		Reason     string         `json:"reason"`
		Activation *rtxActivation `json:"activation"`
	}
	if !readJSON(w, req, &body) {
		return
	}
	if body.Enabled == nil || body.Roles == nil || body.Revision < 1 {
		failure(w, http.StatusBadRequest, "请提供账号状态、角色及当前版本")
		return
	}
	reason := strings.TrimSpace(body.Reason)
	if utf8.RuneCountInString(reason) > 200 || strings.ContainsFunc(reason, unicode.IsControl) {
		failure(w, http.StatusBadRequest, "变更说明最多 200 字，请使用单行文本")
		return
	}
	roles := map[string]bool{}
	for _, role := range *body.Roles {
		definition, ok := roleDefinition(role)
		if roles[role] || !ok || !definition.Assignable {
			failure(w, http.StatusBadRequest, "请选择有效的业务角色")
			return
		}
		roles[role] = true
	}
	var password identity.Password
	if profile := body.Activation; profile != nil {
		if !s.canManageRTX(accountAccess(ctx)) || !*body.Enabled {
			failure(w, http.StatusForbidden, "只有指定管理员可以首次开通导入账号")
			return
		}
		profile.Name = strings.TrimSpace(profile.Name)
		profile.Department = strings.TrimSpace(profile.Department)
		profile.Username = identity.Username(profile.Username)
		if !validActivationField(profile.Name, 100) || profile.Name == "工作台" ||
			!validActivationField(profile.Department, 100) || strings.ContainsAny(profile.Department, ":/\\") ||
			profile.Department == identity.UnassignedDepartment || profile.Department == "team-a" || profile.Department == "team-b" ||
			profile.Username == "" {
			failure(w, http.StatusBadRequest, "请填写核实后的姓名、部门及有效登录账号")
			return
		}
		if !s.acquirePasswordSlot(w) {
			return
		}
		var err error
		password, err = identity.HashPassword(profile.Password)
		<-s.formal.slots
		if err != nil {
			failure(w, http.StatusBadRequest, "初始密码至少 8 个字符，须包含字母大小写、数字或符号中的三类")
			return
		}
	}
	code := chi.URLParam(req, "code")
	var result managedAccount
	err := pgx.BeginFunc(ctx, s.db, func(tx pgx.Tx) error {
		q := store.New(tx)
		admin, err := loadAccount(ctx, q, user)
		if err != nil {
			return err
		}
		if !accountPolicy(admin).Allows(authorization.ManageAccounts) {
			return errAccountPrivilege
		}
		target, err := q.LockManagedAccount(ctx, store.LockManagedAccountParams{Department: user.Department, Code: code, AllowRtx: s.canManageRTX(admin)})
		if err != nil {
			return err
		}
		result = accountView(store.ListManagedAccountsRow(target), admin)
		if !result.Editable {
			return errAccountProtected
		}
		if result.Revision != body.Revision {
			return errAccountRevision
		}
		if (target.NeedsCredentials && *body.Enabled) != (body.Activation != nil) {
			return errActivationProfile
		}
		after := accountState{Enabled: *body.Enabled, Roles: make([]string, 0, len(roles))}
		for _, role := range adminRoles {
			if roles[role.ID] {
				after.Roles = append(after.Roles, role.ID)
			}
		}
		if result.Enabled == after.Enabled && slices.Equal(result.Roles, after.Roles) {
			return nil
		}
		changes, err := json.Marshal(struct {
			Before accountState `json:"before"`
			After  accountState `json:"after"`
			Reason string       `json:"reason,omitempty"`
		}{result.accountState, after, reason})
		if err != nil {
			return err
		}
		extra := make([]string, 0, len(roles))
		for _, id := range after.Roles {
			switch id {
			case "communication", "performanceRules", "settlement", "caseAssignee":
			default:
				extra = append(extra, id)
			}
		}
		if err := q.UpdateManagedAccount(ctx, store.UpdateManagedAccountParams{
			Department: target.Department, Code: code, Enabled: after.Enabled,
			Communication: roles["communication"], PerformanceRules: roles["performanceRules"], Settlement: roles["settlement"], CaseAssignee: roles["caseAssignee"], BusinessPermissions: extra,
		}); err != nil {
			return err
		}
		if profile := body.Activation; profile != nil {
			if !s.canManageRTX(admin) {
				return errAccountPrivilege
			}
			if err := q.SaveOrganizationUnit(ctx, store.SaveOrganizationUnitParams{ID: profile.Department, Name: profile.Department}); err != nil {
				return err
			}
			if err := q.SetRTXActivationProfile(ctx, store.SetRTXActivationProfileParams{Code: code, Name: profile.Name, Department: profile.Department}); err != nil {
				return err
			}
			if err := q.SavePassword(ctx, store.SavePasswordParams{
				AccountCode: code, Username: profile.Username, Salt: password.Salt, Digest: password.Digest,
			}); err != nil {
				return err
			}
			result.Name, result.Department, result.Login = profile.Name, profile.Department, profile.Username
			result.NeedsCredentials = false
		}
		if !after.Enabled {
			if err := q.RevokeAccountSessions(ctx, code); err != nil {
				return err
			}
		}
		if err := q.RecordAccountChange(ctx, store.RecordAccountChangeParams{
			Department: user.Department, Actor: user.Name, Target: code, ClientIp: sourceIP(ctx), Summary: changes,
		}); err != nil {
			return err
		}
		result.Revision++
		result.accountState = after
		return nil
	})
	var dbErr *pgconn.PgError
	switch {
	case errors.Is(err, pgx.ErrNoRows):
		failure(w, http.StatusNotFound, "未找到本部门账号")
	case errors.Is(err, errAccountProtected):
		failure(w, http.StatusConflict, "系统管理员账号由单独授权配置管理")
	case errors.Is(err, errActivationProfile):
		failure(w, http.StatusBadRequest, "首次启用须核对姓名、部门并设置初始密码")
	case errors.As(err, &dbErr) && dbErr.Code == "23505":
		failure(w, http.StatusConflict, "姓名或登录账号已存在")
	case errors.Is(err, errAccountRevision):
		failure(w, http.StatusConflict, "账号已更新，请刷新后重新编辑")
	case errors.Is(err, errAccountPrivilege):
		failure(w, http.StatusForbidden, "账号管理仅向本部门系统管理员开放")
	case err != nil:
		unavailable(w, "update managed account")
	default:
		reply(w, http.StatusOK, result)
	}
}

func (s service) setCrossDepartmentChat(w http.ResponseWriter, req *http.Request, user cases.Identity) {
	ctx := req.Context()
	if !accountPolicy(accountAccess(ctx)).Allows(authorization.ManageAccounts) {
		failure(w, http.StatusForbidden, "需要系统管理权限")
		return
	}
	var input struct {
		Allowed *bool `json:"allowed"`
	}
	if !readJSON(w, req, &input) {
		return
	}
	if input.Allowed == nil {
		failure(w, http.StatusBadRequest, "请选择是否允许跨部门拉群")
		return
	}
	err := pgx.BeginFunc(ctx, s.db, func(tx pgx.Tx) error {
		q := store.New(tx)
		admin, err := loadAccount(ctx, q, user)
		if err != nil {
			return err
		}
		if !accountPolicy(admin).Allows(authorization.ManageAccounts) {
			return errAccountPrivilege
		}
		target, err := q.LockManagedAccount(ctx, store.LockManagedAccountParams{
			Department: user.Department, Code: chi.URLParam(req, "code"), AllowRtx: s.canManageRTX(admin),
		})
		if err != nil {
			return err
		}
		if !accountTargetPolicy(admin, target.Code, target.SystemAdmin).Allows(authorization.GrantCrossDepartment) {
			return errAccountPrivilege
		}
		if target.ChatCrossDepartment == *input.Allowed {
			return nil
		}
		if err := q.SetCrossDepartmentChat(ctx, store.SetCrossDepartmentChatParams{Code: target.Code, Allowed: *input.Allowed}); err != nil {
			return err
		}
		action := "chat_cross_department_revoked"
		if *input.Allowed {
			action = "chat_cross_department_granted"
		}
		return audit(ctx, tx, user, action, target.Code)
	})
	switch {
	case errors.Is(err, pgx.ErrNoRows):
		failure(w, http.StatusNotFound, "未找到可管理的账号")
	case errors.Is(err, errAccountPrivilege):
		failure(w, http.StatusForbidden, "当前账号不能调整这项权限")
	case err != nil:
		unavailable(w, "save cross-department chat access")
	default:
		reply(w, http.StatusOK, map[string]bool{"allowed": *input.Allowed})
	}
}
