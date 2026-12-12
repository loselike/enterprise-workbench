package main

import (
	"context"
	"errors"
	"io"
	"log"
	"net/http"
	"os"
	"os/signal"
	"strconv"
	"syscall"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"

	"workbench.local/workbench/internal/cases"
	"workbench.local/workbench/internal/openim"
	"workbench.local/workbench/internal/pilot"
	"workbench.local/workbench/internal/telemetry"
)

func main() {
	port := 8080
	if rawPort := os.Getenv("WB_DEMO_PORT"); rawPort != "" {
		var err error
		port, err = strconv.Atoi(rawPort)
		if err != nil || port < 1 || port > 65535 {
			log.Fatal("WB_DEMO_PORT must be between 1 and 65535")
		}
	}
	if len(os.Args) == 2 && os.Args[1] == "healthcheck" {
		probeHealth(port)
		return
	}
	dsn := os.Getenv("WB_DATABASE_URL")
	if dsn == "" {
		log.Fatal("set WB_DATABASE_URL to the workbench database")
	}
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	pool, err := pgxpool.New(ctx, dsn)
	if err != nil {
		log.Fatal("invalid database configuration")
	}
	defer pool.Close()
	mode := os.Getenv("WB_AUTH_MODE")
	if mode == "" {
		mode = "demo"
	}
	if mode != "demo" && mode != "formal" {
		log.Fatal("WB_AUTH_MODE must be demo or formal")
	}
	check, cancel := context.WithTimeout(ctx, 5*time.Second)
	var schemaReady bool
	err = pool.QueryRow(check, `SELECT to_regclass('workbench_announcement_read') IS NOT NULL
		AND to_regclass('workbench_performance_snapshot') IS NOT NULL
		AND to_regclass('cpms_import_file') IS NOT NULL
		AND to_regclass('case_workspace_record') IS NOT NULL
		AND to_regclass('workbench_notification_preferences') IS NOT NULL
		AND to_regclass('case_followup') IS NOT NULL
		AND to_regclass('workbench_chat_pin') IS NOT NULL
		AND EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid=to_regclass('pilot_directory_person')
		    AND attname='business_permissions' AND NOT attisdropped)`).Scan(&schemaReady)
	cancel()
	if err != nil || !schemaReady {
		log.Fatal("workbench database unavailable or missing migration 0034")
	}
	if len(os.Args) > 1 && os.Args[1] == "identity" {
		if mode != "formal" {
			log.Fatal("identity management requires WB_AUTH_MODE=formal")
		}
		if err := identityCommand(ctx, pool, os.Args[2:], os.Stdin); err != nil {
			log.Fatal(err)
		}
		return
	}
	webDir := os.Getenv("WB_WEB_DIR")
	if webDir == "" {
		webDir = "web/dist"
	}
	if _, err := os.Stat(webDir + "/index.html"); err != nil {
		log.Fatal("build the frontend or set WB_WEB_DIR")
	}
	if os.Getenv("WB_METRICS_ENABLED") == "1" {
		server, provider, err := telemetry.Start(listenAddress(8082))
		if err != nil {
			log.Fatal("could not configure operational metrics")
		}
		defer func() {
			shutdown, cancel := context.WithTimeout(context.Background(), 2*time.Second)
			defer cancel()
			_ = server.Shutdown(shutdown)
			_ = provider.Shutdown(shutdown)
		}()
		go func() {
			if err := server.ListenAndServe(); err != nil && !errors.Is(err, http.ErrServerClosed) {
				log.Print("private operational metrics listener failed")
			}
		}()
	}
	delivery, err := openim.New(ctx, os.Getenv("WB_OPENIM_API_URL"), os.Getenv("WB_OPENIM_ADMIN_ID"), os.Getenv("WB_OPENIM_SECRET"))
	if err != nil {
		log.Fatal(err)
	}
	files, err := pilot.NewFileServices(pilot.FileServiceSettings{
		S3Endpoint: os.Getenv("WB_FILE_S3_ENDPOINT"), S3Bucket: os.Getenv("WB_FILE_S3_BUCKET"),
		S3AccessKey: os.Getenv("WB_FILE_S3_ACCESS_KEY"), S3SecretKey: os.Getenv("WB_FILE_S3_SECRET_KEY"),
		OfficeURL: os.Getenv("WB_FILE_OFFICE_URL"), OfficeSourceURL: os.Getenv("WB_FILE_OFFICE_SOURCE_URL"),
		OfficeConverterURL: os.Getenv("WB_FILE_OFFICE_CONVERTER_URL"),
		OfficeSecret:       os.Getenv("WB_FILE_OFFICE_SECRET"), TikaURL: os.Getenv("WB_FILE_TIKA_URL"), MountedDirectory: os.Getenv("WB_FILE_MOUNT_DIRECTORY"),
		DepartmentFileQuota: os.Getenv("WB_DEPARTMENT_FILE_QUOTA_BYTES"), DepartmentChatQuota: os.Getenv("WB_DEPARTMENT_CHAT_QUOTA_BYTES"),
	})
	if err != nil {
		log.Fatal(err)
	}
	files.StartMaintenance(ctx, pool)
	var handler http.Handler
	if mode == "formal" {
		key, err := readAuthKey(os.Getenv("WB_AUTH_KEY_FILE"))
		if err != nil {
			log.Fatal(err)
		}
		admins := pilot.FormalAdminSettings{
			RTXReviewerCode:           os.Getenv("WB_RTX_ROSTER_REVIEWER_CODE"),
			AnnouncementPublisherCode: os.Getenv("WB_ANNOUNCEMENT_PUBLISHER_CODE"),
			SuperAdminCode:            os.Getenv("WB_SUPER_ADMIN_CODE"),
		}
		probe, stopProbe := context.WithTimeout(ctx, 5*time.Second)
		warnings, probeErr := admins.ConfigurationWarnings(probe, pool)
		stopProbe()
		if probeErr != nil {
			log.Fatal("unable to validate formal administrator settings")
		}
		for _, warning := range warnings {
			log.Printf("formal administrator setting: %s", warning)
		}
		handler, err = pilot.NewFormalRouter(pool, os.DirFS(webDir), os.Getenv("WB_AUTH_ORIGIN"), key, admins, delivery, files)
		if err != nil {
			log.Fatal(err)
		}
	} else {
		tokenA2 := os.Getenv("WB_DEMO_TEAM_A_SECOND_TOKEN")
		tokenA, tokenB := os.Getenv("WB_DEMO_TEAM_A_TOKEN"), os.Getenv("WB_DEMO_TEAM_B_TOKEN")
		if len(tokenA) < 16 || len(tokenB) < 16 || len(tokenA2) < 16 || tokenA == tokenB || tokenA == tokenA2 || tokenB == tokenA2 {
			log.Fatal("set three distinct demo tokens of at least 16 characters")
		}
		handler = pilot.NewRouter(pool, cases.DemoAccess{TeamAToken: tokenA, TeamASecondToken: tokenA2, TeamBToken: tokenB}, os.DirFS(webDir), delivery, files)
	}
	server := &http.Server{
		Addr:              listenAddress(port),
		Handler:           handler,
		ReadHeaderTimeout: 3 * time.Second,
		ReadTimeout:       15 * time.Second,
		WriteTimeout:      15 * time.Second,
		IdleTimeout:       30 * time.Second,
	}
	var officeServer *http.Server
	if office := files.OfficeSourceHandler(pool, mode == "formal"); office != nil {
		officeServer = &http.Server{
			Addr: listenAddress(8081), Handler: office, ReadHeaderTimeout: 3 * time.Second,
			ReadTimeout: 8 * time.Second, WriteTimeout: 45 * time.Second, IdleTimeout: 30 * time.Second,
		}
		go func() {
			if err := officeServer.ListenAndServe(); err != nil && !errors.Is(err, http.ErrServerClosed) {
				log.Fatal("private Office listener failed: ", err)
			}
		}()
	}
	go func() {
		<-ctx.Done()
		shutdown, cancel := context.WithTimeout(context.Background(), 3*time.Second)
		defer cancel()
		if officeServer != nil {
			_ = officeServer.Shutdown(shutdown)
		}
		if err := server.Shutdown(shutdown); err != nil {
			log.Print("HTTP server shutdown was incomplete")
		}
	}()
	log.Printf("workbench %s listening on %s", mode, server.Addr)
	if err := server.ListenAndServe(); err != nil && !errors.Is(err, http.ErrServerClosed) {
		log.Fatal(err)
	}
}

// The container listens on its private interface. Compose publishes only loopback.
func listenAddress(port int) string {
	if os.Getenv("WB_CONTAINER") == "1" {
		return ":" + strconv.Itoa(port)
	}
	return "127.0.0.1:" + strconv.Itoa(port)
}

func probeHealth(port int) {
	client := &http.Client{
		Timeout:   2 * time.Second,
		Transport: &http.Transport{},
	}
	response, err := client.Get("http://127.0.0.1:" + strconv.Itoa(port) + "/healthz")
	if err != nil {
		log.Fatal("health endpoint did not respond")
	}
	defer response.Body.Close()
	if response.StatusCode != http.StatusOK {
		log.Fatalf("health endpoint returned %d", response.StatusCode)
	}
}

func readAuthKey(path string) ([]byte, error) {
	file, err := os.Open(path)
	if err != nil {
		return nil, errors.New("set WB_AUTH_KEY_FILE to a private auth key")
	}
	defer file.Close()
	info, err := file.Stat()
	if err != nil || !info.Mode().IsRegular() || info.Mode().Perm()&0077 != 0 || info.Size() != 32 {
		return nil, errors.New("auth key must be a private 32-byte file")
	}
	key, err := io.ReadAll(io.LimitReader(file, 33))
	if err != nil || len(key) != 32 {
		return nil, errors.New("could not read auth key")
	}
	return key, nil
}
