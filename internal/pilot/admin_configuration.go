package pilot

import (
	"context"
	"net/http"

	"github.com/jackc/pgx/v5"

	"workbench.local/workbench/internal/authorization"
	"workbench.local/workbench/internal/cases"
)

type adminConfiguration struct {
	Label  string `json:"label"`
	Key    string `json:"key"`
	Code   string `json:"code"`
	Name   string `json:"name,omitempty"`
	Status string `json:"status"`
}

func (a FormalAdminSettings) Configuration(ctx context.Context, db policyReader) ([]adminConfiguration, error) {
	rows, err := db.Query(ctx, `SELECT v.label,v.key,v.code,COALESCE(p.name,''),
	    CASE WHEN v.code='' THEN '未配置'
	         WHEN p.code IS NULL THEN '工号不存在'
	         WHEN NOT p.system_admin THEN '需要系统管理员角色'
	         WHEN NOT p.account_enabled THEN '账号已停用'
		         WHEN w.account_code IS NULL THEN '尚未开通登录'
	         ELSE '已生效' END
	    FROM (VALUES (1,'腾讯通账号开通','WB_RTX_ROSTER_REVIEWER_CODE',$1::text),
	        (2,'公司公告发布','WB_ANNOUNCEMENT_PUBLISHER_CODE',$2::text),
	        (3,'跨部门业绩管理','WB_SUPER_ADMIN_CODE',$3::text)) AS v(seq,label,key,code)
	    LEFT JOIN pilot_directory_person p ON p.code=v.code
	    LEFT JOIN workbench_password w ON w.account_code=p.code ORDER BY v.seq`,
		a.RTXReviewerCode, a.AnnouncementPublisherCode, a.SuperAdminCode)
	if err != nil {
		return nil, err
	}
	return pgx.CollectRows(rows, pgx.RowToStructByPos[adminConfiguration])
}

func (a FormalAdminSettings) ConfigurationWarnings(ctx context.Context, db policyReader) ([]string, error) {
	settings, err := a.Configuration(ctx, db)
	if err != nil {
		return nil, err
	}
	var warnings []string
	for _, setting := range settings {
		if setting.Status != "已生效" {
			warnings = append(warnings, setting.Key+" · "+setting.Status)
		}
	}
	return warnings, nil
}

func (s service) adminConfiguration(w http.ResponseWriter, req *http.Request, _ cases.Identity) {
	ctx := req.Context()
	if !accountPolicy(accountAccess(ctx)).Allows(authorization.ManageAccounts) {
		failure(w, http.StatusForbidden, "查看配置状态需要系统管理员权限")
		return
	}
	if s.formal == nil {
		reply(w, http.StatusOK, map[string]any{"formal": false, "items": []adminConfiguration{}})
		return
	}
	settings := FormalAdminSettings{s.rtxReviewerCode, s.announcementPublisherCode, s.superAdminCode}
	items, err := settings.Configuration(ctx, s.db)
	if err != nil {
		unavailable(w, "read administrator configuration")
		return
	}
	reply(w, http.StatusOK, map[string]any{"formal": true, "items": items})
}
