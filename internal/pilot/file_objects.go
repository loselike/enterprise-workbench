package pilot

import (
	"bytes"
	"context"
	"errors"
	"io"
	"log"
	"net/http"
	"strings"
	"time"

	"github.com/aws/smithy-go"
	"github.com/jackc/pgx/v5"

	"workbench.local/workbench/internal/admin/store"
	"workbench.local/workbench/internal/cases"
	"workbench.local/workbench/internal/files/objectstore"
)

const largeFileLimit = 256 << 20
const renderedFileLimit = 32 << 20
const fileTransferTimeout = 12 * time.Minute

type fileContent struct {
	Bytes  []byte
	Object string
	Size   int64
}

func (s service) openFileContent(ctx context.Context, content fileContent) (io.ReadCloser, error) {
	if content.Object == "" {
		return io.NopCloser(bytes.NewReader(content.Bytes)), nil
	}
	if storage := s.filesConfig.objectStore(content.Object); storage != nil {
		return storage.Open(ctx, content.Object, content.Size)
	}
	return nil, errors.New("file storage is unavailable")
}

func (s service) loadFileContent(ctx context.Context, content fileContent, limit int64) ([]byte, error) {
	if content.Object == "" {
		return content.Bytes, nil
	}
	if content.Size > limit {
		return nil, errFileRenderLimit
	}
	body, err := s.openFileContent(ctx, content)
	if err != nil {
		return nil, err
	}
	defer body.Close()
	data, err := io.ReadAll(io.LimitReader(body, content.Size+1))
	if err == nil && int64(len(data)) != content.Size {
		err = io.ErrUnexpectedEOF
	}
	return data, err
}

func (s service) fileCenterConfig(w http.ResponseWriter, _ *http.Request, _ cases.Identity) {
	limit := fileLimit
	if s.filesConfig.bucket != nil || s.filesConfig.mounted != nil {
		limit = largeFileLimit
	}
	reply(w, http.StatusOK, map[string]any{"uploadLimit": limit, "officePreview": s.filesConfig.office != nil, "contentSearch": s.filesConfig.tika != ""})
}

func (s service) preflightFileDestination(ctx context.Context, user cases.Identity, space, parent, name string) error {
	return pgx.BeginFunc(ctx, s.db, func(tx pgx.Tx) error {
		return s.checkFileDestination(ctx, tx, user, space, parent, name)
	})
}

func (s service) fileCenterUploadCheck(w http.ResponseWriter, req *http.Request, user cases.Identity) {
	params := req.URL.Query()
	name := strings.TrimSpace(params.Get("name"))
	if !validFilename(name) {
		failure(w, http.StatusBadRequest, "请输入有效的名称")
		return
	}
	if err := s.preflightFileDestination(req.Context(), user, params.Get("view"), params.Get("parent"), name); err != nil {
		respondFileError(w, err, "check file destination")
		return
	}
	reply(w, http.StatusOK, struct{}{})
}

func (s service) uploadFileObject(w http.ResponseWriter, req *http.Request, user cases.Identity, space, parent, name string) {
	if req.ContentLength > largeFileLimit {
		failure(w, http.StatusRequestEntityTooLarge, "单个文件最多 256 MB")
		return
	}
	name = strings.TrimSpace(name)
	if !validFilename(name) {
		failure(w, http.StatusBadRequest, "请输入有效的名称")
		return
	}

	ctx := req.Context()
	if err := s.preflightFileDestination(ctx, user, space, parent, name); err != nil {
		respondFileError(w, err, "check large file destination")
		return
	}
	select {
	case s.filesConfig.slots <- struct{}{}:
		defer func() { <-s.filesConfig.slots }()
	default:
		w.Header().Set("Retry-After", "15")
		failure(w, http.StatusTooManyRequests, "当前上传较多，请稍后重试")
		return
	}

	deadline := time.Now().Add(fileTransferTimeout)
	controller := http.NewResponseController(w)
	_ = controller.SetReadDeadline(deadline)
	_ = controller.SetWriteDeadline(deadline)
	ctx, cancel := context.WithDeadline(ctx, deadline)
	defer cancel()

	length := req.ContentLength
	counter := &io.LimitedReader{R: http.MaxBytesReader(w, req.Body, length), N: length}
	content, err := s.stageFileObject(ctx, counter, length)
	if err != nil || counter.N != 0 {
		unavailable(w, "store large file object")
		return
	}
	s.addCenterEntry(w, req.WithContext(ctx), user, space, parent, name, "file", content)
}

func (s service) reserveFileObject(ctx context.Context) (string, error) {
	key := s.filesConfig.newObjectKey()
	_, err := s.db.Exec(ctx, `INSERT INTO pilot_pending_file_object(object_key,expires_at) VALUES ($1,now()+interval '1 hour')`, key)
	return key, err
}

func (s service) stageFileObject(ctx context.Context, body io.Reader, size int64) (fileContent, error) {
	key, err := s.reserveFileObject(ctx)
	if err != nil {
		return fileContent{}, err
	}
	return s.putFileObject(ctx, key, body, size)
}

func (s service) putFileObject(ctx context.Context, key string, body io.Reader, size int64) (fileContent, error) {
	if err := s.filesConfig.objectStore(key).Put(ctx, key, body, size); err != nil {
		var upstream smithy.APIError
		if errors.As(err, &upstream) {
			log.Printf("file object storage returned %s", upstream.ErrorCode())
		}
		return fileContent{}, err
	}
	return fileContent{Object: key, Size: size}, nil
}

func consumeFileObject(ctx context.Context, tx pgx.Tx, key string) error {
	result, err := tx.Exec(ctx, `DELETE FROM pilot_pending_file_object WHERE object_key=$1 AND expires_at>now()`, key)
	if err != nil {
		return err
	}
	if result.RowsAffected() != 1 {
		return errFileScope
	}
	return nil
}

// Uploads can take minutes. Recheck the account and session before making the object visible.
func (s service) recheckUploadAccount(req *http.Request, tx pgx.Tx, user cases.Identity) error {
	ctx := req.Context()
	queries := store.New(tx)
	if digest := browserSessionHash(req, s.formal != nil); digest != nil && req.Header.Get("Authorization") == "" {
		account, err := queries.AccountForSession(ctx, store.AccountForSessionParams{TokenHash: digest, Formal: s.formal != nil})
		if err != nil {
			return err
		}
		if account.Department != user.Department || account.Name != user.Name || !account.AccountEnabled || account.MustChangePassword {
			return errFileScope
		}
		return nil
	}
	account, err := loadAccount(ctx, queries, user)
	if err != nil {
		return err
	}
	if !account.AccountEnabled || account.Code != accountAccess(ctx).Code {
		return errFileScope
	}
	return nil
}

func (s service) cleanOneOrphan(ctx context.Context) error {
	return pgx.BeginFunc(ctx, s.db, func(tx pgx.Tx) error {
		var key string
		err := tx.QueryRow(ctx, `DELETE FROM pilot_pending_file_object WHERE object_key=(
			SELECT object_key FROM pilot_pending_file_object WHERE expires_at<now()
			AND CASE WHEN starts_with(object_key,$1) THEN $2::boolean ELSE $3::boolean END
			ORDER BY expires_at LIMIT 1 FOR UPDATE SKIP LOCKED) RETURNING object_key`,
			objectstore.MountedPrefix, s.filesConfig.mounted != nil, s.filesConfig.bucket != nil).Scan(&key)
		if errors.Is(err, pgx.ErrNoRows) {
			return nil
		}
		if err != nil {
			return err
		}
		return s.filesConfig.objectStore(key).Delete(ctx, key)
	})
}

func (s service) runFileMaintenance(ctx context.Context) {
	if s.filesConfig.bucket == nil && s.filesConfig.mounted == nil && s.filesConfig.tika == "" {
		return
	}
	go func() {
		ticker := time.NewTicker(5 * time.Second)
		defer ticker.Stop()
		for ctx.Err() == nil {
			work, cancel := context.WithTimeout(ctx, 45*time.Second)
			if s.filesConfig.bucket != nil || s.filesConfig.mounted != nil {
				if err := s.cleanOneOrphan(work); err != nil && work.Err() == nil {
					log.Print("could not clean pending file object")
				}
			}
			if s.filesConfig.tika != "" {
				if err := s.indexNextFile(work); err != nil && work.Err() == nil {
					log.Print("could not update file search index")
				}
			}
			cancel()
			select {
			case <-ctx.Done():
				return
			case <-ticker.C:
			}
		}
	}()
}
