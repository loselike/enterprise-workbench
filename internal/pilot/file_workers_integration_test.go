package pilot

import (
	"bytes"
	"context"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"

	"workbench.local/workbench/internal/admin/store"
	"workbench.local/workbench/internal/cases"
)

func fileWorkerTestDB(t *testing.T) (*pgxpool.Pool, context.Context) {
	t.Helper()
	dsn := os.Getenv("WB_TEST_DATABASE_URL")
	if dsn == "" {
		t.Skip("requires isolated migrated test PostgreSQL")
	}
	config, err := pgxpool.ParseConfig(dsn)
	if err != nil {
		t.Fatal(err)
	}
	config.MaxConns = 1
	ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	t.Cleanup(cancel)
	db, err := pgxpool.NewWithConfig(ctx, config)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(db.Close)
	return db, ctx
}

func fileWorkerFixture(t *testing.T, db *pgxpool.Pool, ctx context.Context, name, body string) string {
	t.Helper()
	id := newUUID().String()
	_, err := db.Exec(ctx, `INSERT INTO pilot_file (id,department,name,uploaded_by,contents,modified_at)
		VALUES ($1,'team-a',$2,'演示员工 A1',$3,'2000-01-01')`, id, name, []byte(body))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		if _, err := db.Exec(context.Background(), "DELETE FROM pilot_file WHERE id=$1", id); err != nil {
			t.Error(err)
		}
	})
	return id
}

func TestFileIndexLeaseLeavesConnectionFreeAndPinsRevision(t *testing.T) {
	db, ctx := fileWorkerTestDB(t)
	old := fileWorkerFixture(t, db, ctx, "slow-index.txt", "old text")
	started := make(chan struct{})
	release := make(chan struct{}, 1)
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, req *http.Request) {
		body, err := io.ReadAll(req.Body)
		if err != nil {
			t.Error(err)
			w.WriteHeader(500)
			return
		}
		if string(body) == "old text" {
			close(started)
			select {
			case <-release:
			case <-req.Context().Done():
				return
			}
		}
		_, _ = w.Write(body)
	}))
	defer server.Close()
	defer close(release)
	files, err := NewFileServices(FileServiceSettings{TikaURL: server.URL})
	if err != nil {
		t.Fatal(err)
	}
	s := service{db: db, filesConfig: files}
	done := make(chan error, 1)
	go func() { _, err := s.indexNextFile(ctx); done <- err }()
	select {
	case <-started:
	case err := <-done:
		t.Fatalf("worker finished before extraction: %v", err)
	case <-ctx.Done():
		t.Fatal(ctx.Err())
	}
	newFile := fileWorkerFixture(t, db, ctx, "parallel-index.txt", "other text")
	if found, err := s.indexNextFile(ctx); !found || err != nil {
		t.Fatalf("parallel extraction: %t %v", found, err)
	}
	if _, err := db.Exec(ctx, "UPDATE pilot_file SET version_no=version_no+1,contents=$2 WHERE id=$1",
		old, []byte("new text")); err != nil {
		t.Fatal(err)
	}
	if found, err := s.indexNextFile(ctx); !found || err != nil {
		t.Fatalf("new revision extraction: %t %v", found, err)
	}
	// Release the first request after the replacement was indexed.
	release <- struct{}{}
	if err := <-done; err != nil {
		t.Fatal(err)
	}
	for id, expected := range map[string]string{old: "new text", newFile: "other text"} {
		var body string
		err := db.QueryRow(ctx, "SELECT body FROM pilot_file_search_text WHERE file_id=$1 AND lease_token IS NULL", id).Scan(&body)
		if err != nil || body != expected {
			t.Fatalf("index content: %q %v", body, err)
		}
	}
}

func TestPreparedZipRechecksVersionAndDownloadGrant(t *testing.T) {
	db, ctx := fileWorkerTestDB(t)
	id := fileWorkerFixture(t, db, ctx, "bundle-race.txt", "original")
	user := cases.Identity{Department: "team-a", Name: "演示员工 A2"}
	account, err := loadAccount(ctx, store.New(db), user)
	if err != nil {
		t.Fatal(err)
	}
	ctx = context.WithValue(ctx, accountAccessKey{}, account)
	req := httptest.NewRequest(http.MethodPost, "/api/file-center/download", nil).WithContext(ctx)
	req.Header.Set("Authorization", "Bearer synthetic")
	s := service{db: db}
	entries, err := s.bundleSnapshot(ctx, user, []string{id})
	if err != nil {
		t.Fatal(err)
	}
	var zip bytes.Buffer
	if err := s.buildBundle(ctx, entries, &zip); err != nil || zip.Len() == 0 {
		t.Fatalf("prepare archive: %v", err)
	}
	if _, err := db.Exec(ctx, "UPDATE pilot_file SET version_no=version_no+1 WHERE id=$1", id); err != nil {
		t.Fatal(err)
	}
	if err := s.validateBundle(req, user, entries); !errors.Is(err, errBundleChanged) {
		t.Fatalf("archive version check: %v", err)
	}
	entries, err = s.bundleSnapshot(ctx, user, []string{id})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := db.Exec(ctx, "INSERT INTO pilot_file_policy VALUES ($1,false,false,false)", id); err != nil {
		t.Fatal(err)
	}
	if _, err := db.Exec(ctx, "INSERT INTO pilot_file_grant VALUES ($1,'department','team-a','read')", id); err != nil {
		t.Fatal(err)
	}
	if err := s.validateBundle(req, user, entries); !errors.Is(err, errFileScope) {
		t.Fatalf("archive permission check: %v", err)
	}
	var audits int
	if err := db.QueryRow(ctx, "SELECT count(*) FROM pilot_audit WHERE target=$1 AND action='file_download'", id).Scan(&audits); err != nil || audits != 0 {
		t.Fatalf("blocked archive created success audit: %d %v", audits, err)
	}
}
