package cases

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"testing"

	"github.com/jackc/pgx/v5/pgxpool"
)

func TestCaseTraceWithPostgres(t *testing.T) {
	dsn := os.Getenv("WB_TEST_DATABASE_URL")
	if dsn == "" {
		t.Skip("set WB_TEST_DATABASE_URL and load the synthetic fixtures")
	}
	pool, err := pgxpool.New(context.Background(), dsn)
	if err != nil {
		t.Fatal(err)
	}
	defer pool.Close()
	a := DemoAccess{TeamAToken: "test-token-only-team-a", TeamBToken: "test-token-only-team-b"}
	router := NewRouter(pool, a)
	t.Run("trace the case, batch and chronological assignment history", func(t *testing.T) {
		response := requestTrace(router, "case-a", a.TeamAToken)
		if response.Code != http.StatusOK {
			t.Fatalf("unexpected status %d", response.Code)
		}
		var trace Trace
		if err := json.Unmarshal(response.Body.Bytes(), &trace); err != nil {
			t.Fatal(err)
		}
		if trace.Case.SourceCaseID != "DEMO-CASE-A" || trace.Batch.SourceBatchCode != "DEMO-BATCH-A" {
			t.Fatalf("unexpected case or batch %#v", trace)
		}
		if len(trace.Assignments) != 2 || trace.Assignments[0].SourceTaskID != "DEMO-TASK-1" ||
			trace.Assignments[1].SourceTaskID != "DEMO-TASK-2" ||
			trace.Assignments[0].ID != "assignment-a1" || trace.Assignments[1].ID != "assignment-a2" {
			t.Fatalf("unexpected ordered history %#v", trace.Assignments)
		}
		if trace.Case.CurrentAssignee == nil || *trace.Case.CurrentAssignee != "DEMO-AGENT-2" ||
			trace.Assignments[0].PreviousAssignee != nil ||
			trace.Assignments[1].PreviousAssignee == nil || *trace.Assignments[1].PreviousAssignee != "DEMO-AGENT-1" {
			t.Fatalf("unexpected assignment ownership %#v", trace)
		}
	})
	t.Run("serialize cases without assignment history", func(t *testing.T) {
		response := requestTrace(router, "case-b", a.TeamBToken)
		var trace Trace
		if response.Code != http.StatusOK || json.Unmarshal(response.Body.Bytes(), &trace) != nil ||
			trace.Assignments == nil || len(trace.Assignments) != 0 {
			t.Fatalf("expected an empty array, got status %d", response.Code)
		}
	})
	t.Run("hide cases outside the department scope", func(t *testing.T) {
		outside := requestTrace(router, "case-a", a.TeamBToken)
		missing := requestTrace(router, "missing-case", a.TeamBToken)
		if outside.Code != http.StatusNotFound || missing.Code != outside.Code || outside.Body.String() != missing.Body.String() {
			t.Fatalf("unexpected object scope response: outside=%d missing=%d", outside.Code, missing.Code)
		}
	})
	t.Run("require authentication", func(t *testing.T) {
		for _, token := range []string{"", "invalid-token"} {
			if actual := requestTrace(router, "case-a", token).Code; actual != http.StatusUnauthorized {
				t.Fatalf("expected 401, got %d", actual)
			}
		}
	})
}

func requestTrace(router http.Handler, id, token string) *httptest.ResponseRecorder {
	req := httptest.NewRequest(http.MethodGet, "/api/cases/"+id+"/trace", nil)
	if token != "" {
		req.Header.Set("Authorization", "Bearer "+token)
	}
	response := httptest.NewRecorder()
	router.ServeHTTP(response, req)
	return response
}
