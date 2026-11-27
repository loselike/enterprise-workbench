package pilot

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/csv"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"unicode/utf8"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"

	"workbench.local/workbench/internal/cases"
	"workbench.local/workbench/internal/performance/store"
	"workbench.local/workbench/internal/telemetry"
)

const snapshotMaxBytes = 1 << 20
const snapshotMaxRows = 1000

var snapshotFields = []string{"业务员工号", "委托金额（元）", "回收金额（元）", "回收率（%）", "权重得分", "佣金金额（元）"}
var snapshotDecimal = regexp.MustCompile(`^-?[0-9]{1,11}(\.[0-9]{1,2})?$`)

type numberedPerformanceRow struct {
	performanceRow
	Line int `json:"line"`
}

type snapshotPreview struct {
	Digest          string                   `json:"digest"`
	Rows            []numberedPerformanceRow `json:"rows"`
	PrincipalCents  int64                    `json:"principalCents"`
	RecoveredCents  int64                    `json:"recoveredCents"`
	CommissionCents int64                    `json:"commissionCents"`
	ExistingID      string                   `json:"existingId,omitempty"`
	BlockedReason   string                   `json:"blockedReason,omitempty"`
}

func (s service) performanceImportAccess(w http.ResponseWriter, req *http.Request, user cases.Identity) {
	err := requireSettlementAccess(req.Context(), store.New(s.db), user)
	var business settlementError
	if err != nil && !errors.As(err, &business) {
		settlementFailure(w, err, "check performance import access")
		return
	}
	reply(w, http.StatusOK, map[string]bool{"canImport": err == nil})
}

func (s service) performanceImportTemplate(w http.ResponseWriter, req *http.Request, user cases.Identity) {
	if err := requireSettlementAccess(req.Context(), store.New(s.db), user); err != nil {
		settlementFailure(w, err, "download performance import template")
		return
	}
	w.Header().Set("Content-Type", "text/csv; charset=utf-8")
	w.Header().Set("Content-Disposition", `attachment; filename="workbench-performance.csv"`)
	_, _ = io.WriteString(w, "\ufeff")
	writer := csv.NewWriter(w)
	_ = writer.Write(snapshotFields)
	writer.Flush()
}

func snapshotFailure(message string) error {
	return settlementError{http.StatusBadRequest, message}
}

func parseSnapshotDecimal(value string) (int64, bool) {
	if !snapshotDecimal.MatchString(value) {
		return 0, false
	}
	cents, err := strconv.ParseInt(strings.ReplaceAll(value, ".", ""), 10, 64)
	if err != nil {
		return 0, false
	}
	_, fraction, _ := strings.Cut(value, ".")
	if len(fraction) == 0 {
		cents *= 100
	} else if len(fraction) == 1 {
		cents *= 10
	}
	// The sum of the maximum number of rows must fit precisely in browser integers.
	return cents, cents >= -9_000_000_000_000 && cents <= 9_000_000_000_000
}

func parseSnapshot(raw []byte) (snapshotPreview, error) {
	raw = bytes.TrimPrefix(raw, []byte{0xef, 0xbb, 0xbf})
	if !utf8.Valid(raw) {
		return snapshotPreview{}, snapshotFailure("请使用 UTF-8 编码的 CSV 文件")
	}
	reader := csv.NewReader(bytes.NewReader(raw))
	reader.FieldsPerRecord = len(snapshotFields)
	header, err := reader.Read()
	if err != nil {
		return snapshotPreview{}, snapshotFailure("请使用月度业绩汇总模板中的六个字段")
	}
	order := make([]int, len(snapshotFields))
	for i, field := range snapshotFields {
		order[i] = slices.Index(header, field)
		if order[i] < 0 {
			return snapshotPreview{}, snapshotFailure("缺少字段「" + field + "」，请使用月度业绩汇总模板")
		}
	}
	seen := make(map[string]bool)
	var preview snapshotPreview
	for {
		row, err := reader.Read()
		if errors.Is(err, io.EOF) {
			break
		}
		if err != nil {
			var parse *csv.ParseError
			if errors.As(err, &parse) {
				return snapshotPreview{}, snapshotFailure(fmt.Sprintf("第 %d 行 CSV 格式或字段数不正确", parse.StartLine))
			}
			return snapshotPreview{}, snapshotFailure("请检查 CSV 格式")
		}
		if len(preview.Rows) == snapshotMaxRows {
			return snapshotPreview{}, snapshotFailure("每批最多 1000 条业务员汇总记录")
		}
		line, _ := reader.FieldPos(0)
		at := func(index int) string { return strings.TrimSpace(row[order[index]]) }
		code := at(0)
		if !validActivationField(code, 100) || seen[code] {
			return snapshotPreview{}, snapshotFailure(fmt.Sprintf("第 %d 行工号为空、无效或重复", line))
		}
		seen[code] = true
		principal, principalOK := parseSnapshotDecimal(at(1))
		recovered, recoveredOK := parseSnapshotDecimal(at(2))
		recovery, recoveryOK := parseSnapshotDecimal(at(3))
		weight, weightErr := strconv.ParseInt(at(4), 10, 32)
		commission, commissionOK := parseSnapshotDecimal(at(5))
		if !principalOK || principal < 0 || !recoveredOK || !recoveryOK || recovery < -2147483648 || recovery > 2147483647 ||
			weightErr != nil || weight < 0 || !commissionOK {
			return snapshotPreview{}, snapshotFailure(fmt.Sprintf("第 %d 行金额、回收率或权重得分格式有误", line))
		}
		preview.Rows = append(preview.Rows, numberedPerformanceRow{
			performanceRow: performanceRow{
				Agent: code, PrincipalCents: principal, RecoveredCents: recovered, RecoveryBps: int(recovery),
				WeightScore: int(weight), CommissionCents: commission,
			},
			Line: line,
		})
		preview.PrincipalCents += principal
		preview.RecoveredCents += recovered
		preview.CommissionCents += commission
	}
	if len(preview.Rows) == 0 {
		return snapshotPreview{}, snapshotFailure("文件没有业绩记录")
	}
	canonical := make([]performanceRow, 0, len(preview.Rows))
	for _, row := range preview.Rows {
		canonical = append(canonical, row.performanceRow)
	}
	slices.SortFunc(canonical, func(a, b performanceRow) int { return strings.Compare(a.Agent, b.Agent) })
	data, err := json.Marshal(canonical)
	if err != nil {
		return snapshotPreview{}, err
	}
	digest := sha256.Sum256(data)
	preview.Digest = hex.EncodeToString(digest[:])
	return preview, nil
}

func (s service) readSnapshot(w http.ResponseWriter, req *http.Request, user cases.Identity) (pgtype.Date, string, snapshotPreview, error) {
	if err := requireSettlementAccess(req.Context(), store.New(s.db), user); err != nil {
		return pgtype.Date{}, "", snapshotPreview{}, err
	}
	query := req.URL.Query()
	month, err := settlementMonth(query.Get("month"))
	if err != nil {
		return month, "", snapshotPreview{}, snapshotFailure("请选择有效的业绩数据月")
	}
	filename := strings.TrimSpace(query.Get("name"))
	if !validActivationField(filename, 200) || strings.ContainsAny(filename, "/\\") || !strings.HasSuffix(strings.ToLower(filename), ".csv") {
		return month, "", snapshotPreview{}, snapshotFailure("请选择有效的 CSV 文件")
	}
	raw, err := io.ReadAll(http.MaxBytesReader(w, req.Body, snapshotMaxBytes))
	if err != nil {
		return month, "", snapshotPreview{}, snapshotFailure("文件读取失败或超过 1 MB")
	}
	preview, err := parseSnapshot(raw)
	if err != nil {
		return month, filename, preview, err
	}
	digest := sha256.Sum256([]byte(user.Department + "\x00" + query.Get("month") + "\x00" + preview.Digest))
	preview.Digest = hex.EncodeToString(digest[:])
	return month, filename, preview, nil
}

func existingSnapshot(ctx context.Context, db store.DBTX, department string, month pgtype.Date, preview *snapshotPreview) error {
	var id, digest string
	var existingRows, settlement bool
	err := db.QueryRow(ctx, `
		SELECT COALESCE(s.id::text,''),COALESCE(s.content_digest,''),
		       EXISTS (SELECT 1 FROM pilot_performance_row WHERE department=$1 AND data_month=$2),
		       EXISTS (SELECT 1 FROM performance_settlement WHERE department=$1 AND data_month=$2)
		FROM (SELECT 1) d LEFT JOIN workbench_performance_snapshot s ON s.department=$1 AND s.data_month=$2`, department, month).
		Scan(&id, &digest, &existingRows, &settlement)
	if err != nil {
		return err
	}
	switch {
	case id != "" && digest == preview.Digest:
		preview.ExistingID = id
	case settlement:
		preview.BlockedReason = "该部门该月已有结算批次，无法导入"
	case id != "" || existingRows:
		preview.BlockedReason = "该部门该月已有业绩数据，无法覆盖"
	}
	return nil
}

func validateSnapshotPeople(ctx context.Context, db store.DBTX, dept string, snapshot snapshotPreview) error {
	codes := make([]string, 0, len(snapshot.Rows))
	for _, row := range snapshot.Rows {
		codes = append(codes, row.Agent)
	}
	rows, err := db.Query(ctx, `
		SELECT p.code FROM pilot_directory_person p
		WHERE p.department=$1 AND p.account_enabled AND p.code=ANY($2::text[])
		AND (NOT $3::boolean OR EXISTS(SELECT 1 FROM workbench_password w WHERE w.account_code=p.code))
		ORDER BY p.code FOR SHARE OF p`, dept, codes, formalIdentity(ctx))
	if err != nil {
		return err
	}
	allowed, err := pgx.CollectRows(rows, pgx.RowTo[string])
	if err != nil {
		return err
	}
	eligible := make(map[string]bool, len(allowed))
	for _, code := range allowed {
		eligible[code] = true
	}
	for _, row := range snapshot.Rows {
		if !eligible[row.Agent] {
			return snapshotFailure(fmt.Sprintf("第 %d 行业务员工号必须属于本部门已启用员工", row.Line))
		}
	}
	return nil
}

func (s service) previewPerformanceSnapshot(w http.ResponseWriter, req *http.Request, user cases.Identity) {
	month, _, preview, err := s.readSnapshot(w, req, user)
	if err == nil {
		ctx := req.Context()
		err = existingSnapshot(ctx, s.db, user.Department, month, &preview)
		if err == nil && preview.ExistingID == "" {
			err = validateSnapshotPeople(ctx, s.db, user.Department, preview)
		}
	}
	if err != nil {
		settlementFailure(w, err, "preview performance snapshot")
		return
	}
	reply(w, http.StatusOK, preview)
}

func (s service) commitPerformanceSnapshot(w http.ResponseWriter, req *http.Request, user cases.Identity) {
	month, filename, preview, err := s.readSnapshot(w, req, user)
	if err != nil {
		settlementFailure(w, err, "read performance snapshot")
		return
	}
	if preview.Digest != req.Header.Get("X-Import-Preview") {
		failure(w, http.StatusConflict, "文件内容已变更，请重新预览核对")
		return
	}
	ctx := req.Context()
	var id string
	var duplicate bool
	err = pgx.BeginFunc(ctx, s.db, func(tx pgx.Tx) error {
		q := store.New(tx)
		if err := q.LockPerformanceMonth(ctx, store.LockPerformanceMonthParams{Department: user.Department, DataMonth: month}); err != nil {
			return err
		}
		var active bool
		err := tx.QueryRow(ctx, `
			SELECT account_enabled AND performance_settlement_admin FROM pilot_directory_person
			WHERE department=$1 AND code=$2 FOR SHARE`, user.Department, accountAccess(ctx).Code).Scan(&active)
		if errors.Is(err, pgx.ErrNoRows) || (err == nil && !active) {
			return settlementError{http.StatusForbidden, "当前账号无权导入本部门的业绩"}
		}
		if err != nil {
			return err
		}
		if err := existingSnapshot(ctx, tx, user.Department, month, &preview); err != nil {
			return err
		}
		if preview.ExistingID != "" {
			id, duplicate = preview.ExistingID, true
			return nil
		}
		if preview.BlockedReason != "" {
			return settlementError{http.StatusConflict, preview.BlockedReason}
		}
		if err := validateSnapshotPeople(ctx, tx, user.Department, preview); err != nil {
			return err
		}
		err = tx.QueryRow(ctx, `
			INSERT INTO workbench_performance_snapshot (department,data_month,filename,content_digest,row_count,imported_by)
			VALUES ($1,$2,$3,$4,$5,$6) RETURNING id::text`,
			user.Department, month, filename, preview.Digest, len(preview.Rows), accountAccess(ctx).Code).Scan(&id)
		if err != nil {
			return err
		}
		_, err = tx.CopyFrom(ctx, pgx.Identifier{"pilot_performance_row"},
			[]string{"department", "data_month", "agent", "principal_cents", "recovered_cents", "recovery_bps", "weight_score", "commission_cents"},
			pgx.CopyFromSlice(len(preview.Rows), func(i int) ([]any, error) {
				row := preview.Rows[i]
				return []any{user.Department, month, row.Agent, row.PrincipalCents, row.RecoveredCents,
					int32(row.RecoveryBps), int32(row.WeightScore), row.CommissionCents}, nil
			}))
		if err != nil {
			return err
		}
		return audit(ctx, tx, user, "performance_snapshot_import", id)
	})
	if err != nil {
		telemetry.Import(ctx, "performance", "error")
		settlementFailure(w, err, "commit performance snapshot")
		return
	}
	status := http.StatusCreated
	if duplicate {
		status = http.StatusOK
	} else {
		telemetry.Import(ctx, "performance", "completed")
	}
	reply(w, status, map[string]any{"id": id, "duplicate": duplicate})
}
