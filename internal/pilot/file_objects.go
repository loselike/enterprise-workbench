package pilot

import (
	"bytes"
	"context"
	"crypto/sha256"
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
	Digest []byte
}

func (content fileContent) byteSize() int64 {
	if content.Object != "" {
		return content.Size
	}
	return int64(len(content.Bytes))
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

func (s service) fileUploadLimit() int {
	if s.filesConfig.bucket != nil || s.filesConfig.mounted != nil {
		return largeFileLimit
	}
	return fileLimit
}

func (s service) useFileObject(length int64) bool {
	return (length > fileLimit && s.filesConfig.bucket != nil) || (length > 0 && s.filesConfig.mounted != nil)
}

func fileTransferBusy(w http.ResponseWriter) {
	w.Header().Set("Retry-After", "15")
	failure(w, http.StatusTooManyRequests, "当前上传较多，请稍后重试")
}

func (s service) fileCenterConfig(w http.ResponseWriter, _ *http.Request, _ cases.Identity) {
	reply(w, http.StatusOK, map[string]any{"uploadLimit": s.fileUploadLimit(), "officePreview": s.filesConfig.office != nil, "contentSearch": s.filesConfig.tika != ""})
}

func (s service) preflightFileDestination(ctx context.Context, user cases.Identity, space, parent, name, requestKey string, size int64) error {
	return pgx.BeginFunc(ctx, s.db, func(tx pgx.Tx) error {
		if _, err := tx.Exec(ctx, "SELECT pg_advisory_xact_lock_shared($1)", storageLock); err != nil {
			return err
		}
		if requestKey != "" {
			receipt, err := findUploadReceipt(ctx, tx, requestKey)
			if err == nil {
				if !receipt.matches(user.Department, space, parent, name) {
					return errFileUploadConflict
				}
				return verifiedUploadReceipt(ctx, tx, user, receipt)
			}
			if !errors.Is(err, pgx.ErrNoRows) {
				return err
			}
		}
		if err := s.checkFileDestination(ctx, tx, user, space, parent, name); err != nil {
			return err
		}
		return s.checkDepartmentFileQuota(ctx, tx, user.Department, size)
	})
}

func (s service) fileCenterUploadCheck(w http.ResponseWriter, req *http.Request, user cases.Identity) {
	params := req.URL.Query()
	requestKey, ok := fileUploadKey(w, req, false)
	if !ok {
		return
	}
	name := strings.TrimSpace(params.Get("name"))
	if !validFilename(name) {
		failure(w, http.StatusBadRequest, "请输入有效的名称")
		return
	}
	if err := s.preflightFileDestination(req.Context(), user, params.Get("view"), params.Get("parent"), name, requestKey, 0); err != nil {
		respondFileError(w, err, "check file destination")
		return
	}
	reply(w, http.StatusOK, struct{}{})
}

func (s service) uploadFileObject(w http.ResponseWriter, req *http.Request, user cases.Identity, space, parent, name, requestKey string) {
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
	if err := s.preflightFileDestination(ctx, user, space, parent, name, requestKey, req.ContentLength); err != nil {
		respondFileError(w, err, "check large file destination")
		return
	}
	select {
	case s.filesConfig.slots <- struct{}{}:
		defer func() { <-s.filesConfig.slots }()
	default:
		fileTransferBusy(w)
		return
	}

	ctx, cancel := fileTransferContext(w, req)
	defer cancel()
	content, err := s.stageUploadBody(ctx, w, req, requestKey != "")
	if err != nil {
		unavailable(w, "store large file object")
		return
	}
	defer s.expireUncommittedFileObject(ctx, content.Object)
	s.addCenterEntry(w, req.WithContext(ctx), user, space, parent, name, "file", content, requestKey)
}

func fileTransferContext(w http.ResponseWriter, req *http.Request) (context.Context, context.CancelFunc) {
	deadline := time.Now().Add(fileTransferTimeout)
	controller := http.NewResponseController(w)
	_ = controller.SetReadDeadline(deadline)
	_ = controller.SetWriteDeadline(deadline)
	return context.WithDeadline(req.Context(), deadline)
}

func (s service) stageUploadBody(ctx context.Context, w http.ResponseWriter, req *http.Request, withDigest bool) (fileContent, error) {
	length := req.ContentLength
	counter := &io.LimitedReader{R: http.MaxBytesReader(w, req.Body, length), N: length}
	var body io.Reader = counter
	digest := sha256.New()
	if withDigest {
		body = io.TeeReader(body, digest)
	}
	content, err := s.stageFileObject(ctx, body, length)
	if err != nil {
		return fileContent{}, err
	}
	if counter.N != 0 {
		s.expireUncommittedFileObject(ctx, content.Object)
		return fileContent{}, io.ErrUnexpectedEOF
	}
	if withDigest {
		content.Digest = digest.Sum(nil)
	}
	return content, nil
}

func (s service) expireUncommittedFileObject(ctx context.Context, key string) {
	// Successful commits have already removed the reservation.
	cleanup, cancel := context.WithTimeout(context.WithoutCancel(ctx), time.Second)
	defer cancel()
	if _, err := s.db.Exec(cleanup, `UPDATE pilot_pending_file_object
		SET expires_at=LEAST(expires_at, now()-interval '1 second') WHERE object_key=$1`, key); err != nil {
		log.Print("could not expire pending file object")
	}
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
	if s.filesConfig.tika != "" {
		for range 2 {
			go s.runFileIndexer(ctx)
		}
	}
	if s.filesConfig.bucket == nil && s.filesConfig.mounted == nil {
		return
	}
	go func() {
		ticker := time.NewTicker(5 * time.Second)
		defer ticker.Stop()
		for ctx.Err() == nil {
			work, cancel := context.WithTimeout(ctx, 45*time.Second)
			if err := s.cleanOneOrphan(work); err != nil && work.Err() == nil {
				log.Print("could not clean pending file object")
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
