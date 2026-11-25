package main

import (
	"context"
	"errors"
	"log"
	"net/http"
	"os"
	"os/signal"
	"strconv"
	"syscall"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"

	"workbench.local/workbench/internal/cases"
	"workbench.local/workbench/internal/pilot"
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
	tokenA2 := os.Getenv("WB_DEMO_TEAM_A_SECOND_TOKEN")
	tokenA, tokenB := os.Getenv("WB_DEMO_TEAM_A_TOKEN"), os.Getenv("WB_DEMO_TEAM_B_TOKEN")
	if len(tokenA) < 16 || len(tokenB) < 16 || len(tokenA2) < 16 || tokenA == tokenB || tokenA == tokenA2 || tokenB == tokenA2 {
		log.Fatal("set three distinct demo tokens of at least 16 characters")
	}
	dsn := os.Getenv("WB_DATABASE_URL")
	if dsn == "" {
		log.Fatal("set WB_DATABASE_URL to the local synthetic-data database")
	}
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	pool, err := pgxpool.New(ctx, dsn)
	if err != nil {
		log.Fatal("invalid database configuration")
	}
	defer pool.Close()
	webDir := os.Getenv("WB_WEB_DIR")
	if webDir == "" {
		webDir = "web/dist"
	}
	if _, err := os.Stat(webDir + "/index.html"); err != nil {
		log.Fatal("build the frontend or set WB_WEB_DIR")
	}
	server := &http.Server{
		Addr:              listenAddress(port),
		Handler:           pilot.NewRouter(pool, cases.DemoAccess{TeamAToken: tokenA, TeamASecondToken: tokenA2, TeamBToken: tokenB}, os.DirFS(webDir)),
		ReadHeaderTimeout: 3 * time.Second,
		ReadTimeout:       15 * time.Second,
		WriteTimeout:      15 * time.Second,
		IdleTimeout:       30 * time.Second,
	}
	go func() {
		<-ctx.Done()
		shutdown, cancel := context.WithTimeout(context.Background(), 3*time.Second)
		defer cancel()
		if err := server.Shutdown(shutdown); err != nil {
			log.Print("HTTP server shutdown was incomplete")
		}
	}()
	log.Printf("workbench demo listening on %s", server.Addr)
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
