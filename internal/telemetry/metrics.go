// Package telemetry records low-cardinality operational metrics for the workbench.
package telemetry

import (
	"context"
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/go-chi/chi/v5/middleware"
	"github.com/prometheus/client_golang/prometheus"
	"github.com/prometheus/client_golang/prometheus/promhttp"
	"go.opentelemetry.io/otel"
	"go.opentelemetry.io/otel/attribute"
	otelprom "go.opentelemetry.io/otel/exporters/prometheus"
	"go.opentelemetry.io/otel/metric"
	sdkmetric "go.opentelemetry.io/otel/sdk/metric"
)

var (
	meter           = otel.Meter("enterprise-workbench")
	httpDuration, _ = meter.Float64Histogram("workbench.http.request.duration", metric.WithUnit("s"),
		metric.WithExplicitBucketBoundaries(0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 15))
	imports, _       = meter.Int64Counter("workbench.import.batches")
	indexDuration, _ = meter.Float64Histogram("workbench.file_index.duration", metric.WithUnit("s"))
	notices, _       = meter.Int64Counter("workbench.openim.notices")
	noticeDelay, _   = meter.Float64Histogram("workbench.openim.notification.delay", metric.WithUnit("s"),
		metric.WithExplicitBucketBoundaries(0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 15, 30))
)

func Start(address string) (*http.Server, *sdkmetric.MeterProvider, error) {
	registry := prometheus.NewRegistry()
	exporter, err := otelprom.New(otelprom.WithRegisterer(registry))
	if err != nil {
		return nil, nil, err
	}
	provider := sdkmetric.NewMeterProvider(sdkmetric.WithReader(exporter))
	otel.SetMeterProvider(provider)
	mux := http.NewServeMux()
	mux.Handle("GET /metrics", promhttp.HandlerFor(registry, promhttp.HandlerOpts{}))
	return &http.Server{
		Addr: address, Handler: mux, ReadHeaderTimeout: 3 * time.Second, WriteTimeout: 5 * time.Second,
		IdleTimeout: 15 * time.Second,
	}, provider, nil
}

func ObserveHTTP(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, req *http.Request) {
		if !strings.HasPrefix(req.URL.Path, "/api/") {
			next.ServeHTTP(w, req)
			return
		}
		ww := middleware.NewWrapResponseWriter(w, req.ProtoMajor)
		start := time.Now()
		next.ServeHTTP(ww, req)
		route := chi.RouteContext(req.Context()).RoutePattern()
		if route == "" {
			route = "unmatched"
		}
		status := ww.Status()
		if status == 0 {
			status = http.StatusOK
		}
		httpDuration.Record(req.Context(), time.Since(start).Seconds(), metric.WithAttributes(
			attribute.String("route", route), attribute.String("status_class", strconv.Itoa(status/100)+"xx"),
		))
	})
}

func Import(ctx context.Context, kind, result string) {
	imports.Add(ctx, 1, metric.WithAttributes(attribute.String("kind", kind), attribute.String("result", result)))
}

func FileIndex(ctx context.Context, result string, elapsed time.Duration) {
	indexDuration.Record(ctx, elapsed.Seconds(), metric.WithAttributes(attribute.String("result", result)))
}

func OpenIM(ctx context.Context, result string, latency time.Duration) {
	notices.Add(ctx, 1, metric.WithAttributes(attribute.String("result", result)))
	if result == "delivered" && latency >= 0 {
		noticeDelay.Record(ctx, latency.Seconds())
	}
}
