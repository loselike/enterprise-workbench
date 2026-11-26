package pilot

import (
	_ "embed"
	"encoding/json"
	"net/http"

	"workbench.local/workbench/internal/cases"
)

//go:embed ccds_case_headers.json
var ccdsCaseHeadersJSON []byte

var ccdsCaseHeaders = func() map[string][]string {
	var headers map[string][]string
	if err := json.Unmarshal(ccdsCaseHeadersJSON, &headers); err != nil {
		panic(err)
	}
	return headers
}()

func (s service) checkCCDSTemplate(w http.ResponseWriter, req *http.Request, _ cases.Identity) {
	expected, ok := ccdsCaseHeaders[req.URL.Query().Get("template")]
	if !ok {
		failure(w, http.StatusBadRequest, "请选择已核验的 CCDS 案件模板")
		return
	}
	sheet, _, ok := readImportSheet(w, req, true)
	if !ok {
		return
	}
	result := struct {
		Matches       bool   `json:"matches"`
		ExpectedCount int    `json:"expectedCount"`
		ReceivedCount int    `json:"receivedCount"`
		Column        int    `json:"column,omitempty"`
		ExpectedField string `json:"expectedField,omitempty"`
	}{
		ExpectedCount: len(expected), ReceivedCount: len(sheet.headers),
	}
	for i := range max(len(sheet.headers), len(expected)) {
		if i < len(sheet.headers) && i < len(expected) && sheet.headers[i] == expected[i] {
			continue
		}
		result.Column = i + 1
		if i < len(expected) {
			result.ExpectedField = expected[i]
		}
		break
	}
	result.Matches = result.Column == 0
	reply(w, http.StatusOK, result)
}
