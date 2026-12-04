package pilot

import (
	"net/http"
	"slices"

	"workbench.local/workbench/internal/admin/store"
	"workbench.local/workbench/internal/authorization"
	"workbench.local/workbench/internal/cases"
)

type adminRole struct {
	ID          string   `json:"id"`
	Name        string   `json:"name"`
	Permissions []string `json:"permissions"`
	Assignable  bool     `json:"assignable"`
}

var adminRoles = []adminRole{
	{"communication", "通信管理员", []string{"管理本部门通信规则及人员例外", "配置聊天附件权限及同部门建群权限"}, true},
	{"performanceRules", "业绩规则管理员", []string{"维护并发布权重及佣金规则", "查看规则版本"}, true},
	{"settlement", "佣金结算管理员", []string{"导入本部门月度业绩汇总", "生成佣金结算批次", "登记调整、锁定批次并导出工资表"}, true},
	{"caseAssignee", "案件经办人", []string{"进入本部门可分案员工名单"}, true},
	{caseImportPermission, "案件导入员", []string{"预览、提交和重试本部门案件导入"}, true},
	{caseAssignPermission, "案件分案员", []string{"将本部门未分配案件指派给可接案人员"}, true},
	{caseReassignPermission, "案件改派员", []string{"与案件分案员同时授权时可改派已有案件"}, true},
	{cpmsImportPermission, "CPMS 导入员", []string{"读取、预览并提交本部门委案与还款导入"}, true},
	{cpmsWithdrawPermission, "CPMS 撤回员", []string{"查看并撤回本部门 CPMS 文件或子批次"}, true},
	{performanceDetailPermission, "部门业绩明细查看员", []string{"查看本部门员工的业绩和佣金明细"}, true},
	{performanceExportPermission, "业绩明细导出员", []string{"导出有权查看的业绩和佣金明细"}, true},
	{"system", "系统管理员", []string{"查看本部门账号的授权", "启停本部门普通账号并分配业务角色", "维护企业通信规则和两人单聊权限"}, false},
	{"audit", "审计查看员", []string{"查询本部门操作与登录日志", "查看授权变更明细并按条件导出日志"}, false},
}

func roleDefinition(id string) (adminRole, bool) {
	index := slices.IndexFunc(adminRoles, func(role adminRole) bool { return role.ID == id })
	if index < 0 {
		return adminRole{}, false
	}
	return adminRoles[index], true
}

func (s service) listAdminRoles(w http.ResponseWriter, req *http.Request, user cases.Identity) {
	account := accountAccess(req.Context())
	policy := accountPolicy(account)
	if !policy.Allows(authorization.ReadRoleCatalog) {
		failure(w, http.StatusForbidden, "查看角色目录需要系统管理或审计授权")
		return
	}
	if req.URL.Query().Get("members") != "1" || !policy.Allows(authorization.ManageAccounts) {
		reply(w, http.StatusOK, adminRoles)
		return
	}
	count, err := store.New(s.db).CountManagedRoleMembers(req.Context(), store.CountManagedRoleMembersParams{
		Department: user.Department, AllowRtx: s.canManageRTX(account),
	})
	if err != nil {
		unavailable(w, "count managed role members")
		return
	}
	counts := map[string]int64{
		"communication": count.Communication, "performanceRules": count.PerformanceRules, "settlement": count.Settlement,
		"caseAssignee": count.CaseAssignee, "system": count.SystemAdmin, "audit": count.AuditReader,
	}
	counts[caseImportPermission], counts[caseAssignPermission], counts[caseReassignPermission] = count.CaseImport, count.CaseAssign, count.CaseReassign
	counts[cpmsImportPermission], counts[cpmsWithdrawPermission] = count.CpmsImport, count.CpmsWithdraw
	counts[performanceDetailPermission], counts[performanceExportPermission] = count.PerformanceDetail, count.PerformanceExport
	type roleWithCount struct {
		adminRole
		MemberCount int64 `json:"memberCount"`
	}
	roles := make([]roleWithCount, 0, len(adminRoles))
	for _, role := range adminRoles {
		roles = append(roles, roleWithCount{role, counts[role.ID]})
	}
	reply(w, http.StatusOK, roles)
}
