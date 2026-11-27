package telemetry

import (
	"context"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/go-chi/chi/v5"
)

func TestPrivateMetricsUseRoutePatterns(t *testing.T) {
	server, provider, err := Start("127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer provider.Shutdown(context.Background())
	router := chi.NewRouter()
	router.Use(ObserveHTTP)
	router.Get("/api/chat/{thread}", func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(http.StatusForbidden)
	})
	router.ServeHTTP(httptest.NewRecorder(), httptest.NewRequest(http.MethodGet, "/api/chat/private-thread-id?q=secret", nil))
	Import(context.Background(), "performance", "completed")
	OpenIM(context.Background(), "delivered", 111*time.Millisecond)
	FileIndex(context.Background(), "retry", time.Second)

	response := httptest.NewRecorder()
	server.Handler.ServeHTTP(response, httptest.NewRequest(http.MethodGet, "/metrics", nil))
	metrics := response.Body.String()
	for _, expected := range []string{
		`route="/api/chat/{thread}"`, `status_class="4xx"`, "workbench_import_batches_total",
		"workbench_openim_notification_delay_seconds", "workbench_file_index_duration_seconds",
	} {
		if response.Code != http.StatusOK || !strings.Contains(metrics, expected) {
			t.Fatalf("expected metric %q in response %d", expected, response.Code)
		}
	}
	if strings.Contains(metrics, "private-thread-id") || strings.Contains(metrics, "secret") {
		t.Fatal("metrics leaked request identifiers or query terms")
	}
}
