package pilot

import (
	"bytes"
	"encoding/csv"
	"encoding/json"
	"errors"
	"mime"
	"net/http"
	"strconv"
	"strings"
	"time"
	"unicode"

	"github.com/jackc/pgx/v5"

	"workbench.local/workbench/internal/admin/store"
	"workbench.local/workbench/internal/authorization"
	"workbench.local/workbench/internal/cases"
)

const auditExportLimit = 1000

var errAuditExportTooLarge = errors.New("audit export exceeds limit")
var errAuditExportForbidden = errors.New("audit export requires audit access")

func (s service) exportAudit(mode auditMode) action {
	return func(w http.ResponseWriter, req *http.Request, user cases.Identity) {
		if !requireAuditReader(w, req) {
			return
		}
		if query := req.URL.Query(); query.Has("page") || query.Has("cursor") {
			failure(w, http.StatusBadRequest, "导出范围由筛选条件确定")
			return
		}
		filter, ok := adminAuditFilters(w, req, mode)
		if !ok {
			return
		}
		ctx := req.Context()
		var content *bytes.Buffer
		err := pgx.BeginFunc(ctx, s.db, func(tx pgx.Tx) error {
			q := store.New(tx)
			account, err := q.LockAccountForSignIn(ctx, store.LockAccountForSignInParams{Department: user.Department, Actor: user.Name})
			if errors.Is(err, pgx.ErrNoRows) {
				return errAuditExportForbidden
			}
			if err != nil {
				return err
			}
			if !(authorization.Account{Enabled: account.AccountEnabled, AuditReader: account.AuditReader}).Allows(authorization.ReadAudit) {
				return errAuditExportForbidden
			}
			items, err := readAuditEvents(ctx, q, user.Department, mode, filter, auditExportLimit+1)
			if err != nil {
				return err
			}
			if len(items) > auditExportLimit {
				return errAuditExportTooLarge
			}
			content, err = auditCSV(items, mode)
			if err != nil {
				return err
			}
			kind := "操作日志"
			if mode == loginLog {
				kind = "登录日志"
			}
			return audit(ctx, tx, user, "admin_audit_export", kind+" · "+strconv.Itoa(len(items))+" 条")
		})
		switch {
		case errors.Is(err, errAuditExportForbidden):
			failure(w, http.StatusForbidden, "导出日志需要单独的审计授权")
		case errors.Is(err, errAuditExportTooLarge):
			failure(w, http.StatusUnprocessableEntity, "导出上限为 1000 条，请缩小日期范围或增加筛选条件")
		case err != nil:
			unavailable(w, "export audit events")
		default:
			name := "operation-audit.csv"
			if mode == loginLog {
				name = "login-audit.csv"
			}
			w.Header().Set("Content-Type", "text/csv; charset=utf-8")
			w.Header().Set("Content-Disposition", mime.FormatMediaType("attachment", map[string]string{"filename": name}))
			_, _ = content.WriteTo(w)
		}
	}
}

func auditCSV(items []auditEvent, mode auditMode) (*bytes.Buffer, error) {
	content := bytes.NewBufferString("\ufeff")
	writer := csv.NewWriter(content)
	writer.UseCRLF = true
	header := []string{"事件编号", "时间", "操作人", "来源 IP", "结果", "事件"}
	if mode == operationLog {
		header = append(header, "模块", "操作码", "对象", "变更前", "变更后", "变更说明")
	}
	if err := writer.Write(header); err != nil {
		return nil, err
	}
	for _, item := range items {
		record := []string{strconv.FormatInt(item.ID, 10), item.CreatedAt.In(ruleTimeZone).Format(time.RFC3339),
			item.Actor, item.IP, auditOutcomeLabel(item.Outcome), item.ActionLabel}
		if mode == operationLog {
			var change struct {
				Before json.RawMessage `json:"before"`
				After  json.RawMessage `json:"after"`
				Reason string          `json:"reason"`
			}
			if len(item.Details) != 0 {
				if err := json.Unmarshal(item.Details, &change); err != nil {
					return nil, err
				}
			}
			record = append(record, item.Module.Label, item.Action, item.Target, string(change.Before), string(change.After), change.Reason)
		}
		for i, value := range record {
			record[i] = csvSafeText(value)
		}
		if err := writer.Write(record); err != nil {
			return nil, err
		}
	}
	writer.Flush()
	return content, writer.Error()
}

func auditOutcomeLabel(outcome string) string {
	switch outcome {
	case "success":
		return "成功"
	case "denied":
		return "拒绝"
	case "disabled":
		return "账号停用"
	case "unknown":
		return "未识别访问"
	default:
		return "失败"
	}
}

func csvSafeText(value string) string {
	trimmed := strings.TrimLeftFunc(value, func(r rune) bool { return unicode.IsSpace(r) || unicode.IsControl(r) || r == '\ufeff' })
	if len(trimmed) != len(value) || (trimmed != "" && strings.ContainsRune("=+-@", rune(trimmed[0]))) {
		return "'" + value
	}
	return value
}
