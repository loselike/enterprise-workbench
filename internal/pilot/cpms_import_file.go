package pilot

import (
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"net/http"
	"path"
	"slices"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/xuri/excelize/v2"
)

const cpmsMaxBytes = 10 << 20
const cpmsMaxRows = 5000

type cpmsField struct {
	name     string
	format   string
	required bool
}

var cpmsFields = map[string][]cpmsField{
	"assignment": {
		{"案件ID", "", true}, {"委托方", "", true}, {"业务类型", "", true}, {"手别", "", false},
		{"持卡人", "", false}, {"批次号", "", true}, {"案件编号", "", true}, {"币种", "", true},
		{"账号", "mask", false}, {"卡号", "mask", false}, {"身份证号", "mask", false},
		{"人民币", "money", false}, {"美元", "money", false}, {"欧元", "money", false},
		{"折人民币金额", "money", true}, {"委托日期", "date", true}, {"退单日期", "date", false},
		{"业务员", "", false}, {"业务员编号", "", false}, {"分案时间", "datetime", false},
	},
	"repayment": {
		{"案件ID", "", true}, {"日期", "date", true}, {"客户姓名", "", false}, {"手别", "", false},
		{"案件编号", "", true}, {"币种", "", true}, {"账号", "mask", false}, {"余额", "money", false},
		{"回款", "money", true}, {"扣款", "money", false}, {"纯回收", "money", true},
		{"委托日期", "date", false}, {"业务员", "", false}, {"卡号", "mask", false},
		{"是否结清", "", false}, {"描述", "", false},
	},
}

type cpmsImportLine struct {
	Line      int32    `json:"line"`
	Batch     string   `json:"batch"`
	SourceID  string   `json:"sourceId"`
	Cells     []string `json:"cells"`
	Problem   string   `json:"problem"`
	Withdrawn bool     `json:"withdrawn"`
}

type cpmsImportPreview struct {
	Digest     string           `json:"digest"`
	Total      int              `json:"total"`
	Success    int              `json:"success"`
	BatchCount int              `json:"batchCount"`
	Failures   []cpmsImportLine `json:"failures"`
	ExistingID string           `json:"existingId,omitempty"`
}

func cpmsHeaders(kind string) []string {
	fields := cpmsFields[kind]
	names := make([]string, len(fields))
	for i, field := range fields {
		names[i] = field.name
	}
	return names
}

func cpmsDate(value string, date1904, withTime bool) (string, bool) {
	layouts := []string{"2006-1-2", "2006/1/2", "2006-01-02 15:04:05", "2006/1/2 15:04:05", "2006-01-02 15:04", "2006/1/2 15:04", time.RFC3339}
	var parsed time.Time
	for _, layout := range layouts {
		if candidate, err := time.Parse(layout, value); err == nil {
			parsed = candidate
			break
		}
	}
	if parsed.IsZero() {
		serial, err := strconv.ParseFloat(value, 64)
		if err != nil || !(serial >= 1 && serial <= 2958465) {
			return "", false
		}
		parsed, err = excelize.ExcelDateToTime(serial, date1904)
		if err != nil {
			return "", false
		}
	}
	if parsed.Year() < 1900 || parsed.Year() > 9999 {
		return "", false
	}
	if withTime && (parsed.Hour() != 0 || parsed.Minute() != 0 || parsed.Second() != 0) {
		return parsed.Format("2006-01-02 15:04:05"), true
	}
	return parsed.Format("2006-01-02"), true
}

func cpmsMaskedIdentifier(value string) string {
	tail := []rune(value)
	visible := 0
	for _, char := range tail {
		if char >= '0' && char <= '9' {
			visible++
		}
	}
	if visible <= 10 && strings.ContainsAny(value, "*＊") {
		return value
	}
	if len(tail) > 4 {
		return "****" + string(tail[len(tail)-4:])
	}
	return "****"
}

func parseCPMSImport(raw []byte, extension, kind string) (cpmsImportPreview, []cpmsImportLine, error) {
	sheet := importSheet{maxRows: cpmsMaxRows}
	var err error
	switch extension {
	case ".csv":
		err = readImportCSV(raw, &sheet)
	case ".xlsx":
		err = readImportWorkbook(raw, &sheet, excelize.Options{
			UnzipSizeLimit: 48 << 20, UnzipXMLSizeLimit: 2 << 20, RawCellValue: true,
		})
	default:
		err = errors.New("请选择 XLSX 或 UTF-8 CSV 文件")
	}
	if err != nil {
		return cpmsImportPreview{}, nil, err
	}
	if len(sheet.rows) == 0 {
		return cpmsImportPreview{}, nil, errors.New("文件中没有可导入的明细")
	}
	fields := cpmsFields[kind]
	columns := make([]int, len(fields))
	for i, field := range fields {
		pos := slices.Index(sheet.headers, field.name)
		if pos < 0 {
			return cpmsImportPreview{}, nil, fmt.Errorf("缺少列「%s」", field.name)
		}
		if slices.Contains(sheet.headers[pos+1:], field.name) {
			return cpmsImportPreview{}, nil, fmt.Errorf("列「%s」重复，请保留一列", field.name)
		}
		columns[i] = pos
	}
	preview := cpmsImportPreview{Total: len(sheet.rows), Failures: []cpmsImportLine{}}
	lines := make([]cpmsImportLine, 0, len(sheet.rows))
	batches := make(map[string]bool)
	for _, source := range sheet.rows {
		line := cpmsImportLine{Line: source.line, Cells: make([]string, len(fields))}
		var problems []string
		for i, field := range fields {
			value := ""
			if pos := columns[i]; pos < len(source.columns) {
				value = strings.TrimSpace(source.columns[pos])
			}
			if value == "" {
				if field.required {
					problems = append(problems, field.name+"必填")
				}
				continue
			}
			max := 180
			if field.name == "描述" {
				max = 1000
			}
			if !utf8.ValidString(value) || strings.ContainsRune(value, 0) || utf8.RuneCountInString(value) > max {
				problems = append(problems, field.name+"格式或长度有误")
				continue
			}
			switch field.format {
			case "money":
				if _, ok := parseSnapshotDecimal(value); !ok {
					problems = append(problems, field.name+"金额格式有误")
				}
			case "date", "datetime":
				var ok bool
				value, ok = cpmsDate(value, sheet.date1904, field.format == "datetime")
				if !ok {
					problems = append(problems, field.name+"日期格式有误")
				}
			case "mask":
				value = cpmsMaskedIdentifier(value)
			}
			line.Cells[i] = value
			switch field.name {
			case "批次号":
				line.Batch = value
				batches[value] = true
			case "案件ID":
				line.SourceID = value
			}
		}
		line.Problem = strings.Join(problems, "、")
		if len(problems) == 0 {
			preview.Success++
		} else {
			line.Cells = []string{}
			if len(preview.Failures) < cpmsPageSize {
				preview.Failures = append(preview.Failures, line)
			}
		}
		lines = append(lines, line)
	}
	preview.BatchCount = len(batches)
	return preview, lines, nil
}

func readCPMSImport(w http.ResponseWriter, req *http.Request, department, kind string) (string, cpmsImportPreview, []cpmsImportLine, error) {
	name := strings.TrimSpace(req.URL.Query().Get("name"))
	if !validActivationField(name, 200) || name == "." || strings.ContainsAny(name, "/\\") {
		return "", cpmsImportPreview{}, nil, errors.New("请选择有效的导入文件")
	}
	reader := http.MaxBytesReader(w, req.Body, cpmsMaxBytes)
	contents, err := io.ReadAll(reader)
	if err != nil || len(contents) >= cpmsMaxBytes {
		return "", cpmsImportPreview{}, nil, errors.New("文件读取失败或达到 10 MB")
	}
	preview, lines, err := parseCPMSImport(contents, strings.ToLower(path.Ext(name)), kind)
	if err != nil {
		return "", cpmsImportPreview{}, nil, err
	}
	digest := sha256.New()
	_, _ = io.WriteString(digest, department+"\x00"+kind+"\x00")
	_, _ = digest.Write(contents)
	preview.Digest = hex.EncodeToString(digest.Sum(nil))
	return name, preview, lines, nil
}
