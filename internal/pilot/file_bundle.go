package pilot

import (
	"archive/zip"
	"context"
	"errors"
	"fmt"
	"io"
	"mime"
	"net/http"
	"os"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"

	"workbench.local/workbench/internal/authorization"
	"workbench.local/workbench/internal/cases"
)

const bundleLimit = 40 << 20
const bundleTimeout = 90 * time.Second

var bundleSlots = make(chan struct{}, 2)
var errBundleChanged = errors.New("file changed during archive preparation")

type bundleEntry struct {
	id, name string
	version  int
	size     int64
}

func authorizeBundleEntry(ctx context.Context, tx pgx.Tx, user cases.Identity, id string) (bundleEntry, error) {
	entry, err := pickFile(ctx, tx, user, id)
	if err != nil {
		return bundleEntry{}, err
	}
	facts := authorization.File{Download: entry.CanDownload, Deleted: entry.Deleted, Kind: entry.Kind}
	if !facts.Allows(authorization.BulkDownloadFile) || !validFilename(entry.Name) {
		return bundleEntry{}, errFileScope
	}
	var version int
	var watermark bool
	if err := tx.QueryRow(ctx, `SELECT f.version_no,a.watermark FROM pilot_file f
		CROSS JOIN LATERAL pilot_file_access(f.id,$2,$3) a WHERE f.id=$1::uuid`,
		entry.ID, user.Department, user.Name).Scan(&version, &watermark); err != nil {
		return bundleEntry{}, err
	}
	if watermark {
		return bundleEntry{}, errIndividualDownload
	}
	return bundleEntry{id: entry.ID, name: entry.Name, version: version, size: entry.Size}, nil
}

func bundleReadTransaction(ctx context.Context, db interface {
	Begin(context.Context) (pgx.Tx, error)
}, run func(pgx.Tx) error) error {
	return pgx.BeginFunc(ctx, db, func(tx pgx.Tx) error {
		if _, err := tx.Exec(ctx, "SELECT pg_advisory_xact_lock_shared($1)", storageLock); err != nil {
			return err
		}
		return run(tx)
	})
}

func (s service) bundleSnapshot(ctx context.Context, user cases.Identity, ids []string) ([]bundleEntry, error) {
	entries := make([]bundleEntry, 0, len(ids))
	var total int64
	err := bundleReadTransaction(ctx, s.db, func(tx pgx.Tx) error {
		for _, id := range ids {
			entry, err := authorizeBundleEntry(ctx, tx, user, id)
			if err != nil {
				return err
			}
			total += entry.size
			if total > bundleLimit {
				return errQuota
			}
			entries = append(entries, entry)
		}
		return nil
	})
	return entries, err
}

func (s service) buildBundle(ctx context.Context, entries []bundleEntry, output io.Writer) error {
	bundle := zip.NewWriter(output)
	names := make(map[string]bool, len(entries))
	for _, entry := range entries {
		if err := ctx.Err(); err != nil {
			return err
		}
		name := entry.name
		for duplicate := 2; names[strings.ToLower(name)]; duplicate++ {
			name = fmt.Sprintf("%d-%s", duplicate, entry.name)
		}
		names[strings.ToLower(name)] = true

		var content fileContent
		err := s.db.QueryRow(ctx, `SELECT contents,COALESCE(object_key,''),COALESCE(object_size,0)
			FROM pilot_file WHERE id=$1::uuid AND version_no=$2 AND deleted_at IS NULL`, entry.id, entry.version).
			Scan(&content.Bytes, &content.Object, &content.Size)
		if errors.Is(err, pgx.ErrNoRows) {
			return errBundleChanged
		}
		if err != nil {
			return err
		}
		if content.byteSize() != entry.size {
			return errBundleChanged
		}
		body, err := s.openFileContent(ctx, content)
		if err != nil {
			return err
		}
		dst, err := bundle.Create(name)
		if err == nil {
			_, err = io.CopyN(dst, body, entry.size)
		}
		if err := errors.Join(err, body.Close()); err != nil {
			return err
		}
	}
	return bundle.Close()
}

func (s service) validateBundle(req *http.Request, user cases.Identity, entries []bundleEntry) error {
	ctx := req.Context()
	return bundleReadTransaction(ctx, s.db, func(tx pgx.Tx) error {
		if err := s.recheckUploadAccount(req, tx, user); err != nil {
			return err
		}
		ordered := slices.SortedFunc(slices.Values(entries), func(a, b bundleEntry) int {
			return strings.Compare(a.id, b.id)
		})
		for _, entry := range ordered {
			current, err := authorizeBundleEntry(ctx, tx, user, entry.id)
			if err != nil {
				return err
			}
			if current != entry {
				return errBundleChanged
			}
			if err := saveVisit(ctx, tx, entry.id, user.Name); err != nil {
				return err
			}
			if err := audit(ctx, tx, user, "file_download", entry.id); err != nil {
				return err
			}
		}
		return nil
	})
}

func (s service) bulkFileContent(w http.ResponseWriter, req *http.Request, user cases.Identity) {
	var input struct {
		IDs []string `json:"ids"`
	}
	if !readJSON(w, req, &input) {
		return
	}
	if len(input.IDs) == 0 || len(input.IDs) > 30 {
		failure(w, http.StatusBadRequest, "请选择最多 30 个文件")
		return
	}
	select {
	case bundleSlots <- struct{}{}:
		defer func() { <-bundleSlots }()
	default:
		w.Header().Set("Retry-After", "5")
		failure(w, http.StatusTooManyRequests, "正在处理其他批量下载，请稍后重试")
		return
	}

	ctx, cancel := context.WithTimeout(req.Context(), bundleTimeout)
	defer cancel()
	_ = http.NewResponseController(w).SetWriteDeadline(time.Now().Add(bundleTimeout))
	entries, err := s.bundleSnapshot(ctx, user, input.IDs)
	if errors.Is(err, errQuota) {
		failure(w, http.StatusConflict, "批量下载合计不能超过 40 MB")
		return
	}
	if err != nil {
		respondFileError(w, err, "authorize file bundle")
		return
	}

	// Unlink the private temporary archive immediately; it exists only while open.
	file, err := os.CreateTemp(s.filesConfig.bundleDirectory, ".workbench-bundle-*")
	if err != nil {
		unavailable(w, "open temporary file bundle")
		return
	}
	defer file.Close()
	if err := os.Remove(file.Name()); err != nil {
		unavailable(w, "unlink temporary file bundle")
		return
	}
	if err := s.buildBundle(ctx, entries, file); err != nil {
		respondFileError(w, err, "prepare file bundle")
		return
	}
	length, err := file.Seek(0, io.SeekCurrent)
	if err == nil {
		_, err = file.Seek(0, io.SeekStart)
	}
	if err != nil {
		unavailable(w, "rewind file bundle")
		return
	}

	// Recheck the account, every permission and every file revision before delivery.
	if err := s.validateBundle(req.WithContext(ctx), user, entries); err != nil {
		respondFileError(w, err, "authorize prepared file bundle")
		return
	}
	w.Header().Set("Content-Type", "application/zip")
	w.Header().Set("Content-Disposition", mime.FormatMediaType("attachment", map[string]string{"filename": "文件批量下载.zip"}))
	w.Header().Set("Content-Length", strconv.FormatInt(length, 10))
	_, _ = io.CopyN(w, file, length)
}
