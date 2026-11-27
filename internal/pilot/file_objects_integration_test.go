package pilot

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/jackc/pgx/v5/pgxpool"
)

func TestCleanExpiredMountedFileObject(t *testing.T) {
	dsn := os.Getenv("WB_TEST_DATABASE_URL")
	if dsn == "" {
		t.Skip("requires migrated synthetic PostgreSQL database")
	}
	ctx := context.Background()
	db, err := pgxpool.New(ctx, dsn)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	dir := t.TempDir()
	if err := os.WriteFile(filepath.Join(dir, ".workbench-storage"), []byte("workbench-files-v1\n"), 0600); err != nil {
		t.Fatal(err)
	}
	files, err := NewFileServices(FileServiceSettings{MountedDirectory: dir})
	if err != nil {
		t.Fatal(err)
	}
	keys := []string{files.newObjectKey(), newUUID().String(), files.newObjectKey()}
	defer func() {
		_, _ = db.Exec(ctx, "DELETE FROM pilot_pending_file_object WHERE object_key=ANY($1)", keys)
	}()
	if _, err := db.Exec(ctx, `INSERT INTO pilot_pending_file_object(object_key,expires_at)
		VALUES ($1,now()-interval '2 minutes'),($2,now()-interval '3 minutes'),($3,now()+interval '1 hour')`,
		keys[0], keys[1], keys[2]); err != nil {
		t.Fatal(err)
	}
	for _, key := range []string{keys[0], keys[2]} {
		if err := files.objectStore(key).Put(ctx, key, strings.NewReader("qa"), 2); err != nil {
			t.Fatal(err)
		}
	}
	if err := (service{db: db, filesConfig: files}).cleanOneOrphan(ctx); err != nil {
		t.Fatal(err)
	}
	for idx, key := range keys {
		var pending bool
		if err := db.QueryRow(ctx, "SELECT EXISTS(SELECT 1 FROM pilot_pending_file_object WHERE object_key=$1)", key).Scan(&pending); err != nil || pending != (idx != 0) {
			t.Fatalf("pending[%d]=%t, %v", idx, pending, err)
		}
	}
	if _, err := files.objectStore(keys[0]).Open(ctx, keys[0], 2); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("expired object: %v", err)
	}
	active, err := files.objectStore(keys[2]).Open(ctx, keys[2], 2)
	if err != nil {
		t.Fatal(err)
	}
	active.Close()
}
