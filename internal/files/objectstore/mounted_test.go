package objectstore

import (
	"context"
	"io"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestMountedObjects(t *testing.T) {
	dir := t.TempDir()
	if _, err := NewMounted(dir); err == nil {
		t.Fatal("accepted an uninitialized mount")
	}
	if err := os.WriteFile(filepath.Join(dir, mountMarker), []byte("workbench-files-v1\n"), 0600); err != nil {
		t.Fatal(err)
	}
	store, err := NewMounted(dir)
	if err != nil {
		t.Fatal(err)
	}
	ctx := context.Background()
	const key = "linux/aabbccdd-0000-0000-0000-000000000001"
	if err := store.Put(ctx, key, strings.NewReader("short"), 20); err == nil {
		t.Fatal("accepted an incomplete upload")
	}
	if _, err := store.Open(ctx, key, 5); err == nil {
		t.Fatal("opened an incomplete upload")
	}
	if err := store.Put(ctx, key, strings.NewReader("file"), 4); err != nil {
		t.Fatal(err)
	}
	if err := store.Put(ctx, key, strings.NewReader("same"), 4); err == nil {
		t.Fatal("replaced an existing immutable object")
	}
	file, err := store.Open(ctx, key, 4)
	if err != nil {
		t.Fatal(err)
	}
	data, err := io.ReadAll(file)
	file.Close()
	if err != nil || string(data) != "file" {
		t.Fatalf("data = %q, error = %v", data, err)
	}
	if err := store.Delete(ctx, key); err != nil {
		t.Fatal(err)
	}
	if _, err := store.Open(ctx, "linux/../.workbench-storage", 19); err == nil {
		t.Fatal("accepted a path")
	}
	if err := os.Symlink(mountMarker, filepath.Join(dir, strings.TrimPrefix(key, MountedPrefix))); err != nil {
		t.Fatal(err)
	}
	if _, err := store.Open(ctx, key, 19); err == nil {
		t.Fatal("followed a symbolic link")
	}
	if err := os.Remove(filepath.Join(dir, mountMarker)); err != nil {
		t.Fatal(err)
	}
	if err := store.Put(ctx, key, strings.NewReader("file"), 4); err == nil {
		t.Fatal("wrote to a detached mount")
	}
}
