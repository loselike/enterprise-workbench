package pilot

import (
	"net/http"
	"slices"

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
	{"communication", "通信管理员", []string{"管理通信规则及人员例外", "配置聊天附件权限及同部门建群权限"}, true},
	{"performanceRules", "业绩规则管理员", []string{"维护并发布权重及佣金规则", "查看规则版本"}, true},
	{"settlement", "佣金结算管理员", []string{"导入本部门月度业绩汇总", "生成佣金结算批次", "登记调整、锁定批次并导出工资表"}, true},
	{"caseAssignee", "案件经办人", []string{"进入本部门可分案员工名单"}, true},
	{"system", "系统管理员", []string{"查看本部门账号的授权", "启停本部门普通账号并分配业务角色"}, false},
	{"audit", "审计查看员", []string{"查询本部门操作与登录日志", "查看授权变更明细并按条件导出日志"}, false},
}

func roleDefinition(id string) (adminRole, bool) {
	index := slices.IndexFunc(adminRoles, func(role adminRole) bool { return role.ID == id })
	if index < 0 {
		return adminRole{}, false
	}
	return adminRoles[index], true
}

func (s service) listAdminRoles(w http.ResponseWriter, req *http.Request, _ cases.Identity) {
	account := accountAccess(req.Context())
	if !accountPolicy(account).Allows(authorization.ReadRoleCatalog) {
		failure(w, http.StatusForbidden, "查看角色目录需要系统管理或审计授权")
		return
	}
	reply(w, http.StatusOK, adminRoles)
}
