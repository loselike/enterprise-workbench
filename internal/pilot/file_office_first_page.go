package pilot

import (
	"bytes"
	"context"
	"encoding/hex"
	"encoding/json"
	"errors"
	"image/jpeg"
	"io"
	"net/http"
	"net/url"
	"path"
	"strings"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/golang-jwt/jwt/v5"
	"github.com/jackc/pgx/v5"

	"workbench.local/workbench/internal/admin/store"
	"workbench.local/workbench/internal/authorization"
	"workbench.local/workbench/internal/cases"
)

const officeFirstPageInputLimit = 8 << 20
const officeFirstPageOutputLimit = 2 << 20

var officeConverterHTTP = &http.Client{
	CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
}

func (s service) officeFirstPage(w http.ResponseWriter, req *http.Request, user cases.Identity) {
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("X-Content-Type-Options", "nosniff")
	session := browserSessionHash(req, s.formal != nil)
	if session == nil {
		failure(w, http.StatusUnauthorized, "请通过工作台登录后预览")
		return
	}
	var input struct {
		Ticket string `json:"ticket"`
	}
	if !readJSONLimit(w, req, &input, 256) {
		return
	}
	digest := shaTicket(input.Ticket)
	if digest == nil {
		failure(w, http.StatusNotFound, "预览凭证不可用")
		return
	}
	id := chi.URLParam(req, "id")
	ctx, cancel := context.WithTimeout(req.Context(), 8*time.Second)
	defer cancel()

	extension, err := s.checkOfficeFirstPage(ctx, user, id, session, digest)
	if err != nil {
		respondFileError(w, err, "check Office first page")
		return
	}
	office := s.filesConfig.office
	select {
	case office.firstPageSlots <- struct{}{}:
	default:
		w.WriteHeader(http.StatusNoContent)
		return
	}
	image, err := office.renderFirstPage(ctx, extension, input.Ticket, hex.EncodeToString(digest))
	<-office.firstPageSlots
	if err != nil {
		w.WriteHeader(http.StatusNoContent)
		return
	}

	if _, err := s.checkOfficeFirstPage(ctx, user, id, session, digest); err != nil {
		respondFileError(w, err, "recheck Office first page")
		return
	}
	w.Header().Set("Content-Type", "image/jpeg")
	_, _ = w.Write(image)
}

func (s service) checkOfficeFirstPage(ctx context.Context, user cases.Identity, id string, session, digest []byte) (string, error) {
	var extension string
	err := pgx.BeginFunc(ctx, s.db, func(tx pgx.Tx) error {
		file, err := pickFile(ctx, tx, user, id)
		if err != nil {
			return err
		}
		_, extension = officeType(file.Name)
		if file.Deleted || file.Kind != "file" || extension == "" || file.Size > officeFirstPageInputLimit {
			return pgx.ErrNoRows
		}
		access, err := loadFileAccess(ctx, tx, id, user)
		if err != nil {
			return err
		}
		if !access.allows(authorization.PreviewFile) || access.Watermark {
			return errFileScope
		}
		var valid bool
		err = tx.QueryRow(ctx, `SELECT EXISTS (
			SELECT 1 FROM pilot_office_ticket t JOIN pilot_file f ON f.id=t.file_id
			WHERE t.token_hash=$1 AND t.session_hash=$2 AND f.id=$3::uuid
				AND t.version_no=f.version_no AND f.deleted_at IS NULL AND t.expires_at>now()
		)`, digest, session, id).Scan(&valid)
		if err != nil {
			return err
		}
		if !valid {
			return pgx.ErrNoRows
		}
		account, err := store.New(tx).AccountForSession(ctx, store.AccountForSessionParams{
			TokenHash: session, Formal: s.formal != nil,
		})
		if err != nil {
			return err
		}
		if !account.AccountEnabled || account.MustChangePassword || account.Name != user.Name || account.Department != user.Department {
			return errFileScope
		}
		return nil
	})
	return extension, err
}

func (o officeSettings) renderFirstPage(ctx context.Context, extension, ticket, key string) ([]byte, error) {
	claims := jwt.MapClaims{
		"async": false, "filetype": extension, "outputtype": "jpg", "key": key,
		"url":       o.source.JoinPath("office-source", ticket).String(),
		"thumbnail": map[string]any{"aspect": 1, "first": true, "width": 1000, "height": 1400},
		"exp":       time.Now().Add(30 * time.Second).Unix(),
	}
	token, err := jwt.NewWithClaims(jwt.SigningMethodHS256, claims).SignedString(o.secret)
	if err != nil {
		return nil, err
	}
	body, err := json.Marshal(map[string]string{"token": token})
	if err != nil {
		return nil, err
	}
	endpoint := o.converter.JoinPath("converter")
	endpoint.RawQuery = url.Values{"shardkey": {key}}.Encode()
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, endpoint.String(), bytes.NewReader(body))
	if err != nil {
		return nil, err
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Accept", "application/json")

	response, err := officeConverterHTTP.Do(req)
	if err != nil {
		return nil, err
	}
	defer response.Body.Close()
	var result struct {
		EndConvert bool   `json:"endConvert"`
		Error      int    `json:"error"`
		FileURL    string `json:"fileUrl"`
	}
	if response.StatusCode != http.StatusOK ||
		json.NewDecoder(io.LimitReader(response.Body, 8192)).Decode(&result) != nil ||
		!result.EndConvert || result.Error != 0 {
		return nil, errors.New("Office first-page conversion did not complete")
	}
	return o.readOfficeFirstPageImage(ctx, result.FileURL)
}

func (o officeSettings) readOfficeFirstPageImage(ctx context.Context, rawURL string) ([]byte, error) {
	result, err := url.Parse(rawURL)
	cache := path.Join("/", o.converter.Path, "cache", "files") + "/"
	if err != nil || result.Scheme != o.converter.Scheme || result.Host != o.converter.Host ||
		result.User != nil || !strings.HasPrefix(result.Path, cache) || path.Clean(result.Path) != result.Path ||
		result.RawPath != "" || path.Ext(result.Path) != ".jpg" {
		return nil, errors.New("invalid Office first-page URL")
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, result.String(), nil)
	if err != nil {
		return nil, err
	}
	response, err := officeConverterHTTP.Do(req)
	if err != nil {
		return nil, err
	}
	defer response.Body.Close()
	if response.StatusCode != http.StatusOK {
		return nil, errors.New("unavailable Office first-page image")
	}
	content, err := io.ReadAll(io.LimitReader(response.Body, officeFirstPageOutputLimit+1))
	if err != nil || len(content) > officeFirstPageOutputLimit {
		return nil, errors.New("invalid Office first-page size")
	}
	image, err := jpeg.DecodeConfig(bytes.NewReader(content))
	if err != nil || image.Width > 1000 || image.Height > 1400 {
		return nil, errors.New("invalid Office first-page image")
	}
	return content, nil
}
