package pilot

import (
	"bytes"
	"encoding/csv"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"slices"
	"testing"

	"github.com/xuri/excelize/v2"

	"workbench.local/workbench/internal/cases"
)

func TestCCDSTemplateCheck(t *testing.T) {
	for _, test := range []struct {
		template, first, extension string
		count                      int
	}{
		{template: "standard", first: "个案序列号", extension: "csv", count: 152},
		{template: "cgi", first: "*个案序列号", extension: "xlsx", count: 123},
		{template: "car-loan", first: "个案序列号", extension: "csv", count: 129},
	} {
		t.Run(test.template, func(t *testing.T) {
			headers := slices.Clone(ccdsCaseHeaders[test.template])
			if len(headers) != test.count || headers[0] != test.first {
				t.Fatalf("unexpected profile for %s", test.template)
			}
			check := func(headers []string, expectedColumn int, expectedField string) {
				t.Helper()
				buffer := new(bytes.Buffer)
				if test.extension == "csv" {
					writer := csv.NewWriter(buffer)
					if err := writer.WriteAll([][]string{headers}); err != nil {
						t.Fatal(err)
					}
				} else {
					book := excelize.NewFile()
					defer book.Close()
					values := make([]any, len(headers))
					for i, field := range headers {
						values[i] = field
					}
					if err := book.SetSheetRow("Sheet1", "A1", &values); err != nil {
						t.Fatal(err)
					}
					if err := book.Write(buffer); err != nil {
						t.Fatal(err)
					}
				}
				request := httptest.NewRequest(http.MethodPost,
					"/api/cases/import-center/template-check?name=header."+test.extension+"&template="+test.template, buffer)
				response := httptest.NewRecorder()
				service{}.checkCCDSTemplate(response, request, cases.Identity{})
				if response.Code != http.StatusOK {
					t.Fatalf("status %d: %s", response.Code, response.Body)
				}
				var result struct {
					Matches                      bool
					ExpectedCount, ReceivedCount int
					Column                       int
					ExpectedField                string
				}
				if err := json.Unmarshal(response.Body.Bytes(), &result); err != nil {
					t.Fatal(err)
				}
				if result.Matches != (expectedColumn == 0) || result.Column != expectedColumn ||
					result.ExpectedField != expectedField || result.ExpectedCount != test.count || result.ReceivedCount != len(headers) {
					t.Errorf("unexpected result: %+v", result)
				}
			}
			check(headers, 0, "")
			check(headers[:len(headers)-1], len(headers), headers[len(headers)-1])
			check(append(slices.Clone(headers), "额外字段"), len(headers)+1, "")
			headers[0], headers[1] = headers[1], headers[0]
			check(headers, 1, test.first)
		})
	}
}
