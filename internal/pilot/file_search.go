package pilot

import (
	"context"
	"errors"
	"io"
	"log"
	"net/http"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"

	"workbench.local/workbench/internal/cases"
	"workbench.local/workbench/internal/telemetry"
)

type fileMatch struct {
	ID          string   `json:"id"`
	Name        string   `json:"name"`
	Kind        string   `json:"kind"`
	Space       string   `json:"space"`
	Location    []string `json:"location"`
	LocationIDs []string `json:"locationIds"`
	CanLocate   bool     `json:"canLocate"`
	MatchedName bool     `json:"matchedName"`
}

var searchEscaper = strings.NewReplacer("!", "!!", "%", "!%", "_", "!_")

func (s service) fileCenterSearch(w http.ResponseWriter, req *http.Request, user cases.Identity) {
	query, ok := recentSearch(w, req)
	if !ok {
		return
	}
	limit, ok := recentLimit(w, req)
	if !ok {
		return
	}
	if query == "" {
		reply(w, http.StatusOK, []fileMatch{})
		return
	}
	pattern := "%" + searchEscaper.Replace(query) + "%"
	rows, err := s.db.Query(req.Context(), `WITH RECURSIVE matches AS (
		SELECT id, true AS by_name FROM pilot_file
		WHERE department=$1 AND deleted_at IS NULL AND lower(name) LIKE lower($3) ESCAPE '!'
		UNION ALL
		SELECT x.file_id, false FROM pilot_file_search_text x JOIN pilot_file f ON f.id=x.file_id AND f.version_no=x.version_no
		WHERE $5 AND f.department=$1 AND f.deleted_at IS NULL AND x.body IS NOT NULL AND lower(x.body) LIKE lower($3) ESCAPE '!'
	), visible AS (
		SELECT f.id,f.name,f.kind,f.space,f.parent_id,f.uploaded_by,f.modified_at,bool_or(m.by_name) AS by_name
		FROM matches m JOIN pilot_file f ON f.id=m.id
		CROSS JOIN LATERAL pilot_file_access(f.id,$1,$2) access
		WHERE access.level<>'deny'
		GROUP BY f.id ORDER BY by_name DESC,f.modified_at DESC,f.id LIMIT $4
	), ancestors AS (
		SELECT v.id AS item_id, f.id, f.name, f.parent_id, 1 AS depth
		FROM visible v JOIN pilot_file f ON f.id=v.parent_id AND f.department=$1 AND f.deleted_at IS NULL
		CROSS JOIN LATERAL pilot_file_access(f.id,$1,$2) access WHERE access.level<>'deny'
		UNION ALL
		SELECT a.item_id,f.id,f.name,f.parent_id,a.depth+1
		FROM ancestors a JOIN pilot_file f ON f.id=a.parent_id AND f.department=$1 AND f.deleted_at IS NULL
		CROSS JOIN LATERAL pilot_file_access(f.id,$1,$2) access WHERE access.level<>'deny'
	)
	SELECT v.id::text,v.name,v.kind,v.space,
		ARRAY(SELECT a.name FROM ancestors a WHERE a.item_id=v.id ORDER BY a.depth DESC),
		ARRAY(SELECT a.id::text FROM ancestors a WHERE a.item_id=v.id ORDER BY a.depth DESC),
		CASE WHEN v.parent_id IS NULL THEN v.space='department' OR v.uploaded_by=$2
		     ELSE EXISTS(SELECT 1 FROM ancestors a WHERE a.item_id=v.id AND a.parent_id IS NULL)
		END, v.by_name
	FROM visible v ORDER BY v.by_name DESC,v.modified_at DESC,v.id`,
		user.Department, user.Name, pattern, limit, s.filesConfig.tika != "")
	if err != nil {
		unavailable(w, "search files")
		return
	}
	hits, err := pgx.CollectRows(rows, pgx.RowToStructByPos[fileMatch])
	if err != nil {
		unavailable(w, "read file search results")
		return
	}
	reply(w, http.StatusOK, hits)
}

var tikaClient = func() *http.Client {
	transport := http.DefaultTransport.(*http.Transport).Clone()
	transport.Proxy = nil
	return &http.Client{
		Transport:     transport,
		CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
	}
}()

const indexableFile = `f.kind='file' AND f.deleted_at IS NULL
	AND COALESCE(f.object_size,octet_length(f.contents)) <= $1
	AND lower(f.name) ~ '\.(docx?|xls[x]?|ppt[x]?|odt|ods|odp|rtf|pdf|txt|csv|md)$'`

func fileIndexState(ctx context.Context, tx pgx.Tx, id string) (string, error) {
	var state string
	err := tx.QueryRow(ctx, `SELECT CASE
		WHEN NOT (`+indexableFile+`) THEN 'unsupported'
		WHEN x.file_id IS NULL THEN 'pending'
		WHEN x.lease_token IS NOT NULL THEN CASE WHEN x.lease_until>now() THEN 'indexing' ELSE 'pending' END
		WHEN x.retry_after IS NOT NULL THEN 'retry'
		WHEN x.extraction_status='unsupported' THEN 'unsupported'
		WHEN x.body IS NULL THEN 'empty' ELSE 'ready' END
		FROM pilot_file f LEFT JOIN pilot_file_search_text x ON x.file_id=f.id AND x.version_no=f.version_no
		WHERE f.id=$2::uuid`, renderedFileLimit, id).Scan(&state)
	return state, err
}

func (s service) indexNextFile(ctx context.Context) (bool, error) {
	// Claim in a single short statement; Tika and the object store run outside it.
	token := newUUID().String()
	var id string
	var version int
	err := s.db.QueryRow(ctx, `WITH candidate AS (
		SELECT f.id,f.version_no FROM pilot_file f
		LEFT JOIN pilot_file_search_text x ON x.file_id=f.id AND x.version_no=f.version_no
		WHERE `+indexableFile+`
		AND (x.file_id IS NULL OR x.retry_after<=now() OR x.lease_until<=now())
		ORDER BY f.modified_at,f.id LIMIT 1 FOR UPDATE OF f SKIP LOCKED
	)
	INSERT INTO pilot_file_search_text (file_id,version_no,lease_token,lease_until)
	SELECT id,version_no,$2::uuid,now()+interval '2 minutes' FROM candidate
	ON CONFLICT (file_id) DO UPDATE SET version_no=EXCLUDED.version_no,body=NULL,retry_after=NULL,
		extraction_status=NULL,lease_token=EXCLUDED.lease_token,lease_until=EXCLUDED.lease_until
	WHERE pilot_file_search_text.version_no<>EXCLUDED.version_no OR
		pilot_file_search_text.retry_after<=now() OR pilot_file_search_text.lease_until<=now()
	RETURNING file_id::text,version_no`, renderedFileLimit, token).Scan(&id, &version)
	if errors.Is(err, pgx.ErrNoRows) {
		return false, nil
	}
	if err != nil {
		return false, err
	}

	var content fileContent
	err = s.db.QueryRow(ctx, `SELECT contents,COALESCE(object_key,''),COALESCE(object_size,octet_length(contents))
		FROM pilot_file WHERE id=$1::uuid AND version_no=$2 AND deleted_at IS NULL`, id, version).
		Scan(&content.Bytes, &content.Object, &content.Size)
	if errors.Is(err, pgx.ErrNoRows) {
		// A removed or replaced revision cannot become searchable.
		_, err = s.db.Exec(ctx, `DELETE FROM pilot_file_search_text WHERE file_id=$1::uuid AND lease_token=$2::uuid`, id, token)
		return true, err
	}
	if err != nil {
		return false, err
	}

	parseCtx, cancel := context.WithTimeout(ctx, 40*time.Second)
	started := time.Now()
	text, err := s.extractFileText(parseCtx, content)
	cancel()
	status := "indexed"
	var body *string
	switch {
	case errors.Is(err, errUnindexable):
		status = "unsupported"
	case err != nil:
		status = "retry"
	case text != "":
		body = &text
	}
	result, err := s.db.Exec(ctx, `UPDATE pilot_file_search_text x SET body=$4,indexed_at=now(),
		extraction_status=$5,retry_after=CASE WHEN $5='retry' THEN now()+interval '10 minutes' END,
		lease_token=NULL,lease_until=NULL
		FROM pilot_file f WHERE f.id=x.file_id AND f.id=$1::uuid AND f.version_no=$2
		AND x.version_no=$2 AND x.lease_token=$3::uuid AND f.deleted_at IS NULL`, id, version, token, body, status)
	if err != nil {
		return false, err
	}
	if result.RowsAffected() == 0 {
		status = "superseded"
		_, err = s.db.Exec(ctx, `DELETE FROM pilot_file_search_text WHERE file_id=$1::uuid AND lease_token=$2::uuid`, id, token)
	}
	telemetry.FileIndex(ctx, status, time.Since(started))
	return true, err
}

func (s service) runFileIndexer(ctx context.Context) {
	ticker := time.NewTicker(3 * time.Second)
	defer ticker.Stop()
	for ctx.Err() == nil {
		processed, err := s.indexNextFile(ctx)
		if err != nil && ctx.Err() == nil {
			log.Print("could not update file search index")
		}
		if processed && err == nil {
			continue
		}
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
		}
	}
}

var errUnindexable = errors.New("document cannot be indexed")

func (s service) extractFileText(ctx context.Context, content fileContent) (string, error) {
	body, err := s.openFileContent(ctx, content)
	if err != nil {
		return "", err
	}
	defer body.Close()
	req, err := http.NewRequestWithContext(ctx, http.MethodPut, s.filesConfig.tika, body)
	if err != nil {
		return "", err
	}
	req.ContentLength = content.Size
	req.Header.Set("Content-Type", "application/octet-stream")
	req.Header.Set("Accept", "text/plain")
	req.Header.Set("X-Tika-PDFOcrStrategy", "no_ocr")
	response, err := tikaClient.Do(req)
	if err != nil {
		return "", err
	}
	defer response.Body.Close()
	switch response.StatusCode {
	case http.StatusOK:
		const indexBytes = 256 << 10
		text, err := io.ReadAll(io.LimitReader(response.Body, indexBytes))
		return strings.TrimSpace(strings.ToValidUTF8(strings.ReplaceAll(string(text), "\x00", ""), "")), err
	case http.StatusNoContent, http.StatusUnsupportedMediaType, http.StatusUnprocessableEntity:
		return "", errUnindexable
	default:
		return "", errors.New("text extraction service unavailable")
	}
}
