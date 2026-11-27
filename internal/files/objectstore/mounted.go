package objectstore

import (
	"context"
	"errors"
	"io"
	"io/fs"
	"os"
	"path/filepath"
	"strings"
	"syscall"
)

const MountedPrefix = "linux/"
const mountMarker = ".workbench-storage"

type Mounted struct {
	path string
}

func NewMounted(directory string) (*Mounted, error) {
	if directory == "" {
		return nil, nil
	}
	if !filepath.IsAbs(directory) || filepath.Clean(directory) == "/" {
		return nil, errors.New("configure an absolute, dedicated Linux file storage directory")
	}
	store := &Mounted{path: directory}
	root, err := store.root()
	if err != nil {
		return nil, errors.New("Linux file storage is unavailable or missing its mount marker")
	}
	root.Close()
	return store, nil
}

func (s *Mounted) root() (*os.Root, error) {
	root, err := os.OpenRoot(s.path)
	if err != nil {
		return nil, err
	}
	if marker, err := openRegular(root, mountMarker); err == nil {
		info, statErr := marker.Stat()
		if statErr == nil && info.Mode().IsRegular() && info.Size() == int64(len("workbench-files-v1\n")) {
			value, readErr := io.ReadAll(io.LimitReader(marker, 32))
			marker.Close()
			if readErr == nil && string(value) == "workbench-files-v1\n" {
				return root, nil
			}
		} else {
			marker.Close()
		}
	}
	root.Close()
	return nil, errors.New("invalid Linux file storage marker")
}

func openRegular(root *os.Root, name string) (*os.File, error) {
	before, err := root.Lstat(name)
	if err != nil {
		return nil, err
	}
	if !before.Mode().IsRegular() {
		return nil, fs.ErrInvalid
	}
	file, err := root.OpenFile(name, os.O_RDONLY|syscall.O_NONBLOCK, 0)
	if err != nil {
		return nil, err
	}
	opened, err := file.Stat()
	if err != nil || !opened.Mode().IsRegular() || !os.SameFile(before, opened) {
		file.Close()
		return nil, fs.ErrInvalid
	}
	return file, nil
}

func mountedName(key string) (string, error) {
	name, ok := strings.CutPrefix(key, MountedPrefix)
	if !ok || len(name) != 36 {
		return "", fs.ErrInvalid
	}
	for index, character := range name {
		switch index {
		case 8, 13, 18, 23:
			if character != '-' {
				return "", fs.ErrInvalid
			}
		default:
			if !strings.ContainsRune("0123456789abcdef", character) {
				return "", fs.ErrInvalid
			}
		}
	}
	return name, nil
}

func (s *Mounted) Put(ctx context.Context, key string, data io.Reader, size int64) error {
	name, err := mountedName(key)
	if err != nil {
		return err
	}
	root, err := s.root()
	if err != nil {
		return err
	}
	defer root.Close()
	staging := name + ".part"
	file, err := root.OpenFile(staging, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0600)
	if err != nil {
		return err
	}
	defer root.Remove(staging)

	_, copyErr := io.CopyN(file, data, size)
	var syncErr error
	if copyErr == nil && ctx.Err() == nil {
		syncErr = file.Sync()
	}
	if err := errors.Join(copyErr, ctx.Err(), syncErr, file.Close()); err != nil {
		return err
	}
	if err := root.Link(staging, name); err != nil {
		return err
	}
	dir, err := root.Open(".")
	if err != nil {
		return err
	}
	defer dir.Close()
	return dir.Sync()
}

func (s *Mounted) Open(ctx context.Context, key string, size int64) (io.ReadCloser, error) {
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	name, err := mountedName(key)
	if err != nil {
		return nil, err
	}
	root, err := s.root()
	if err != nil {
		return nil, err
	}
	defer root.Close()
	file, err := openRegular(root, name)
	if err != nil {
		return nil, err
	}
	info, err := file.Stat()
	if err != nil || !info.Mode().IsRegular() || info.Size() != size {
		file.Close()
		return nil, errors.New("stored file size or type does not match")
	}
	return file, nil
}

func (s *Mounted) Delete(_ context.Context, key string) error {
	name, err := mountedName(key)
	if err != nil {
		return err
	}
	root, err := s.root()
	if err != nil {
		return err
	}
	defer root.Close()
	for _, path := range []string{name, name + ".part"} {
		if err := root.Remove(path); err != nil && !errors.Is(err, fs.ErrNotExist) {
			return err
		}
	}
	return nil
}
