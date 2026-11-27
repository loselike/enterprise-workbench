package pilot

import (
	"bytes"
	"encoding/csv"
	"errors"
	"fmt"
	"io"
	"net/http"
	"path"
	"strconv"
	"strings"
	"unicode/utf8"

	"github.com/xuri/excelize/v2"

	"workbench.local/workbench/internal/cases"
)

const importMaxRows = 100

type sourceImportRow struct {
	line    int32
	columns []string
}

type importSheet struct {
	headers     []string
	rows        []sourceImportRow
	headersOnly bool
	maxRows     int
	date1904    bool
}

func (sheet *importSheet) add(line int32, columns []string) error {
	if len(columns) > 200 {
		return errors.New("导入文件最多支持 200 列")
	}
	if line == 1 {
		for _, header := range columns {
			if utf8.RuneCountInString(header) > 80 {
				return errors.New("列名不得超过 80 个字符")
			}
		}
		sheet.headers = columns
		return nil
	}
	maxRows := sheet.maxRows
	if maxRows == 0 {
		maxRows = importMaxRows
	}
	for _, cell := range columns {
		if strings.TrimSpace(cell) != "" {
			if len(sheet.rows) >= maxRows {
				return fmt.Errorf("导入文件最多支持 %d 条数据", maxRows)
			}
			sheet.rows = append(sheet.rows, sourceImportRow{line, columns})
			break
		}
	}
	return nil
}

func readImportCSV(data []byte, sheet *importSheet) error {
	data = bytes.TrimPrefix(data, []byte("\xef\xbb\xbf"))
	if !utf8.Valid(data) {
		return errors.New("请使用 UTF-8 编码的 CSV")
	}
	reader := csv.NewReader(bytes.NewReader(data))
	reader.FieldsPerRecord = -1
	for {
		columns, err := reader.Read()
		if errors.Is(err, io.EOF) {
			return nil
		}
		if err != nil {
			return errors.New("CSV 格式有误，请检查引号及列分隔符")
		}
		line, _ := reader.FieldPos(0)
		if err := sheet.add(int32(line), columns); err != nil || sheet.headersOnly {
			return err
		}
	}
}

func readImportXLSX(data []byte, sheet *importSheet) error {
	return readImportWorkbook(data, sheet, excelize.Options{
		UnzipSizeLimit: 8 << 20, UnzipXMLSizeLimit: 1 << 20, RawCellValue: true,
	})
}

func readImportWorkbook(data []byte, sheet *importSheet, options excelize.Options) error {
	book, err := excelize.OpenReader(bytes.NewReader(data),
		options)
	if err != nil {
		return errors.New("无法读取 XLSX，请检查文件格式")
	}
	defer book.Close()
	if props, err := book.GetWorkbookProps(); err == nil && props.Date1904 != nil {
		sheet.date1904 = *props.Date1904
	}
	sheets := book.GetSheetList()
	if len(sheets) != 1 {
		return errors.New("请上传只有一个工作表的 XLSX")
	}
	rows, err := book.Rows(sheets[0])
	if err != nil {
		return errors.New("无法读取 XLSX 工作表")
	}
	defer rows.Close()
	for line := int32(1); rows.Next(); line++ {
		if line > excelize.TotalRows {
			return errors.New("XLSX 工作表行号超出范围")
		}
		columns, err := rows.Columns(excelize.Options{RawCellValue: true})
		if err != nil {
			return errors.New("无法读取 XLSX 单元格")
		}
		if err := sheet.add(line, columns); err != nil || sheet.headersOnly {
			return err
		}
	}
	if rows.Error() != nil {
		return errors.New("无法完整读取 XLSX 工作表")
	}
	return nil
}

func readImportSheet(w http.ResponseWriter, req *http.Request, headersOnly bool) (importSheet, string, bool) {
	sheet := importSheet{headersOnly: headersOnly}
	name := strings.TrimSpace(req.URL.Query().Get("name"))
	extension := strings.ToLower(path.Ext(name))
	if !validFilename(name) || (extension != ".xlsx" && extension != ".csv") {
		failure(w, http.StatusBadRequest, "请选择 XLSX 或 CSV 文件")
		return sheet, "", false
	}
	data, err := io.ReadAll(http.MaxBytesReader(w, req.Body, 1<<20))
	if err != nil {
		failure(w, http.StatusBadRequest, "请上传可读取且不超过 1 MB 的文件")
		return sheet, "", false
	}
	if extension == ".csv" {
		err = readImportCSV(data, &sheet)
	} else {
		err = readImportXLSX(data, &sheet)
	}
	if err != nil {
		failure(w, http.StatusBadRequest, err.Error())
		return sheet, "", false
	}
	if !headersOnly && (len(sheet.headers) < 2 || len(sheet.rows) == 0) {
		failure(w, http.StatusBadRequest, "首行请填写表头，并至少填写一行案件数据")
		return sheet, "", false
	}
	return sheet, name, true
}

func (s service) inspectImportFile(w http.ResponseWriter, req *http.Request, _ cases.Identity) {
	if sheet, _, ok := readImportSheet(w, req, false); ok {
		reply(w, http.StatusOK, map[string]any{"headers": sheet.headers, "total": len(sheet.rows)})
	}
}

func (s service) previewImportFile(w http.ResponseWriter, req *http.Request, user cases.Identity) {
	sheet, name, ok := readImportSheet(w, req, false)
	if !ok {
		return
	}
	query := req.URL.Query()
	source, sourceErr := strconv.Atoi(query.Get("idColumn"))
	serial, serialErr := strconv.Atoi(query.Get("serialColumn"))
	if sourceErr != nil || serialErr != nil || source < 0 || serial < 0 ||
		source == serial || max(source, serial) >= len(sheet.headers) {
		failure(w, http.StatusBadRequest, "请将两个必填字段映射到不同的文件列")
		return
	}
	rows := make([]caseImportRow, 0, len(sheet.rows))
	for _, row := range sheet.rows {
		item := caseImportRow{Line: row.line}
		if source < len(row.columns) {
			item.SourceID = row.columns[source]
		}
		if serial < len(row.columns) {
			item.Serial = row.columns[serial]
		}
		rows = append(rows, item)
	}
	s.previewImportRows(w, req, user, name, "", rows)
}
