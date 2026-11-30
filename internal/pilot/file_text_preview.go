package pilot

import (
	"bytes"
	"encoding/csv"
	"errors"
	"io"
	"path"
	"strings"
	"unicode/utf8"

	"golang.org/x/text/encoding/simplifiedchinese"
	"golang.org/x/text/encoding/unicode"
)

const (
	textPreviewBytes = 512 << 10
	textPreviewRows  = 1000
	textPreviewCols  = 100
)

var errUnsupportedTextPreview = errors.New("unsupported text preview")

type textFilePreview struct {
	Format      string     `json:"format"`
	Text        string     `json:"text,omitempty"`
	Rows        [][]string `json:"rows,omitempty"`
	Columns     int        `json:"columns,omitempty"`
	Truncated   bool       `json:"truncated"`
	Malformed   bool       `json:"malformed,omitempty"`
	CanDownload bool       `json:"canDownload"`
}

func textPreviewFormat(name string) string {
	switch strings.ToLower(path.Ext(name)) {
	case ".csv":
		return "csv"
	case ".tsv":
		return "tsv"
	case ".txt", ".md", ".json", ".log":
		return "text"
	default:
		return ""
	}
}

func readTextFilePreview(source io.Reader, size int64, format string) (textFilePreview, error) {
	data, err := io.ReadAll(io.LimitReader(source, textPreviewBytes))
	if err != nil {
		return textFilePreview{}, err
	}
	if int64(len(data)) < min(size, textPreviewBytes) {
		return textFilePreview{}, io.ErrUnexpectedEOF
	}
	truncated := size > int64(len(data))
	text := decodePreviewText(data, truncated)
	result := textFilePreview{Format: format, Truncated: truncated}
	if format == "text" {
		result.Text = text
		return result, nil
	}

	reader := csv.NewReader(strings.NewReader(text))
	reader.FieldsPerRecord = -1
	if format == "tsv" {
		reader.Comma = '\t'
	}
	for {
		row, err := reader.Read()
		if errors.Is(err, io.EOF) {
			break
		}
		atEnd := reader.InputOffset() == int64(len(text))
		if truncated && atEnd && (err != nil || !strings.HasSuffix(text, "\n")) {
			break
		}
		if err != nil {
			return textFilePreview{Format: "text", Text: text, Truncated: truncated, Malformed: true}, nil
		}
		if len(result.Rows) == textPreviewRows {
			result.Truncated = true
			break
		}
		if len(row) > textPreviewCols {
			row = row[:textPreviewCols]
			result.Truncated = true
		}
		result.Columns = max(result.Columns, len(row))
		result.Rows = append(result.Rows, row)
	}
	return result, nil
}

func decodePreviewText(data []byte, truncated bool) string {
	switch {
	case bytes.HasPrefix(data, []byte{0xff, 0xfe}), bytes.HasPrefix(data, []byte{0xfe, 0xff}):
		if truncated && len(data)%2 != 0 {
			data = data[:len(data)-1]
		}
		if decoded, err := unicode.UTF16(unicode.LittleEndian, unicode.ExpectBOM).NewDecoder().Bytes(data); err == nil {
			return string(decoded)
		}
	case bytes.HasPrefix(data, []byte{0xef, 0xbb, 0xbf}):
		return strings.ToValidUTF8(string(data[3:]), "�")
	}
	if utf8.Valid(data) {
		return string(data)
	}
	if truncated {
		for n := 1; n < utf8.UTFMax && n < len(data); n++ {
			if prefix := data[:len(data)-n]; utf8.Valid(prefix) && !utf8.FullRune(data[len(data)-n:]) {
				return string(prefix)
			}
		}
	}
	if decoded, err := simplifiedchinese.GB18030.NewDecoder().Bytes(data); err == nil {
		return string(decoded)
	}
	return strings.ToValidUTF8(string(data), "�")
}
