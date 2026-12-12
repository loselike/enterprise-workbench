package pilot

import "strings"

type auditModule struct {
	ID       string `json:"id"`
	Label    string `json:"label"`
	prefixes []string
}

var auditModules = []auditModule{
	{"admin", "系统管理", []string{"admin_"}},
	{"communication", "即时通讯", []string{"communication_", "chat_"}},
	{"files", "文件共享", []string{"file_", "smb_"}},
	{"cases", "案件管理", []string{"case_"}},
	{"performance", "业绩管理", []string{"performance_"}},
	{"other", "其他", nil},
}

var auditActionLabels = map[string]string{
	"admin_account_provisioned":       "登记正式账号",
	"admin_password_reset":            "重置初始密码",
	"admin_password_changed":          "修改密码",
	"admin_account_changed":           "修改账号设置",
	"admin_company_announcement":      "发布公司公告",
	"performance_report_exported":     "导出业绩与佣金明细",
	"performance_snapshot_import":     "导入月度业绩汇总",
	"performance_cpms_import":         "导入 CPMS 明细",
	"performance_cpms_withdraw_file":  "撤回 CPMS 导入文件",
	"performance_cpms_withdraw_batch": "撤回 CPMS 委案批次",
	"admin_audit_export":              "导出审计日志",
	"case_import":                     "导入案件",
	"case_followup_create":            "创建案件待办",
	"case_followup_done":              "完成案件待办",
	"case_followup_cancelled":         "取消案件待办",
	"case_assign":                     "分配案件",
	"communication_pair_save":         "保存两人通信权限",
	"communication_pair_reset":        "恢复两人默认通信规则",
	"communication_person_policy":     "变更人员通信权限",
	"communication_chat_access":       "变更附件与建群权限",
	"communication_rule_save":         "保存通信规则",
	"communication_rule_delete":       "删除通信规则",
	"chat_attachment_send":            "发送聊天附件",
	"chat_attachment_read":            "下载聊天附件",
	"chat_attachment_preview":         "预览聊天附件",
	"chat_group_create":               "创建群聊",
	"chat_group_rename":               "修改群名称",
	"chat_group_announcement":         "更新群公告",
	"chat_group_invite_policy":        "修改群邀请权限",
	"chat_group_invite":               "邀请群成员",
	"chat_group_remove":               "移出群成员",
	"chat_group_promote":              "设置群管理员",
	"chat_group_demote":               "取消群管理员",
	"chat_cross_department_granted":   "授予跨部门拉群权限",
	"chat_cross_department_revoked":   "收回跨部门拉群权限",
	"file_ownership_changed":          "交接部门文件",
	"file_permissions":                "变更文件权限",
	"file_download":                   "下载文件",
	"file_upload":                     "上传文件",
	"file_view":                       "预览文件",
	"file_print":                      "打印文件",
	"file_share":                      "分享文件",
	"file_folder_create":              "创建文件夹",
	"file_copy_create":                "创建文件副本",
	"file_copy":                       "复制文件",
	"file_move":                       "移动文件",
	"file_trash":                      "移入回收站",
	"file_restore":                    "从回收站恢复",
	"file_version_upload":             "上传文件版本",
	"file_version_restore":            "恢复文件版本",
	"smb_view":                        "预览共享目录文件",
	"smb_download":                    "下载共享目录文件",
	"smb_upload":                      "上传共享目录文件",
	"smb_folder_create":               "创建共享目录文件夹",
	"performance_rule_created":        "新建业绩规则",
	"performance_rule_saved":          "编辑业绩规则草稿",
	"performance_rule_published":      "发布业绩规则",
	"performance_settlement_created":  "新建结算批次",
	"performance_settlement_adjusted": "登记结算调整",
	"performance_settlement_locked":   "锁定结算批次",
	"performance_payroll_exported":    "导出工资表",
}

func moduleForAction(action string) auditModule {
	for _, module := range auditModules {
		for _, prefix := range module.prefixes {
			if strings.HasPrefix(action, prefix) {
				return module
			}
		}
	}
	return auditModules[len(auditModules)-1]
}

func modulePatterns(id string) ([]string, bool) {
	patterns := []string{}
	for _, module := range auditModules {
		if module.ID == id || id == "other" {
			for _, prefix := range module.prefixes {
				patterns = append(patterns, strings.ReplaceAll(prefix, "_", "\\_")+"%")
			}
		}
	}
	return patterns, id == "" || id == "other" || len(patterns) != 0
}
