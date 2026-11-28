package pilot

import (
	"archive/zip"
	"bytes"
	"context"
	"crypto/sha256"
	"errors"
	"io"
	"mime"
	"net/http"
	"slices"
	"strings"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"

	"workbench.local/workbench/internal/authorization"
	"workbench.local/workbench/internal/cases"
)

var errFileRenderLimit = errors.New("file exceeds render limit")

type fileEntry struct {
	ID          string    `json:"id"`
	Name        string    `json:"name"`
	Kind        string    `json:"kind"`
	Space       string    `json:"space"`
	Parent      string    `json:"parent"`
	Size        int64     `json:"size"`
	Creator     string    `json:"creator"`
	ModifiedBy  string    `json:"modifiedBy"`
	CreatedAt   time.Time `json:"createdAt"`
	ModifiedAt  time.Time `json:"modifiedAt"`
	Deleted     bool      `json:"deleted"`
	Favorite    bool      `json:"favorite"`
	CanDownload bool      `json:"canDownload"`
	CanManage   bool      `json:"canManage"`
}

const fileCenterFields = `f.id::text, f.name, f.kind, f.space, COALESCE(f.parent_id::text,''), COALESCE(f.object_size,octet_length(f.contents),0),
    f.uploaded_by, COALESCE(f.modified_by,f.uploaded_by), f.created_at, f.modified_at, f.deleted_at IS NOT NULL,
    EXISTS (SELECT 1 FROM pilot_file_favorite v WHERE v.file_id=f.id AND v.member=$2), access.allow_download, f.uploaded_by=$2`
const fileCenterJoin = ` CROSS JOIN LATERAL pilot_file_access(f.id,$1,$2) access `
const fileCenterVisible = `f.department=$1 AND access.level<>'deny'`
const storageLock = 18151001

var (
	errFileConflict = errors.New("file name conflict")
	errFileScope    = errors.New("file action outside scope")
	errFileTree     = errors.New("invalid file tree destination")
)

func respondFileError(w http.ResponseWriter, err error, operation string) {
	switch {
	case errors.Is(err, pgx.ErrNoRows):
		failure(w, http.StatusNotFound, "文件或目录不存在")
	case errors.Is(err, errFileRenderLimit):
		failure(w, http.StatusUnprocessableEntity, "在线预览文件最多 32 MB")
	case errors.Is(err, errOfficeRate):
		failure(w, http.StatusTooManyRequests, "预览操作频繁，请稍后重试")
	case errors.Is(err, errUnsupportedPDF):
		failure(w, http.StatusUnprocessableEntity, "请选择有效的 PDF 文件。水印仅支持 PDF")
	case errors.Is(err, errVersionLimit):
		failure(w, http.StatusConflict, "此文件已达到测试环境的版本数上限")
	case errors.Is(err, errRestrictedTransfer):
		failure(w, http.StatusForbidden, "请先调整该文件或目录的访问权限，再执行移动或复制")
	case errors.Is(err, errIndividualDownload):
		failure(w, http.StatusForbidden, "请逐个下载带水印的文件")
	case errors.Is(err, errFileScope):
		failure(w, http.StatusForbidden, "当前账号没有操作权限")
	case errors.Is(err, errFileTree):
		failure(w, http.StatusBadRequest, "请选择同一空间内有效的目标目录")
	case errors.Is(err, errFileConflict):
		failure(w, http.StatusConflict, "目标目录已有同名项")
	case errors.Is(err, errFileUploadConflict):
		failure(w, http.StatusConflict, "此上传标识已用于其他文件，请重新选择文件")
	case errors.Is(err, errQuota):
		failure(w, http.StatusConflict, "部门文件已达到容量上限")
	default:
		unavailable(w, operation)
	}
}

func pickFile(ctx context.Context, db policyReader, user cases.Identity, id string) (fileEntry, error) {
	var parsed pgtype.UUID
	if id == "" || parsed.Scan(id) != nil {
		return fileEntry{}, pgx.ErrNoRows
	}
	rows, err := db.Query(ctx, "SELECT "+fileCenterFields+" FROM pilot_file f "+fileCenterJoin+" WHERE "+fileCenterVisible+" AND f.id=$3", user.Department, user.Name, parsed)
	if err != nil {
		return fileEntry{}, err
	}
	return pgx.CollectOneRow(rows, pgx.RowToStructByPos[fileEntry])
}

func (s service) fileCenterList(w http.ResponseWriter, req *http.Request, user cases.Identity) {
	view := req.URL.Query().Get("view")
	parent := req.URL.Query().Get("parent")
	var conditions string
	switch view {
	case "department", "personal":
		if parent != "" {
			row, err := pickFile(req.Context(), s.db, user, parent)
			if err != nil {
				respondFileError(w, err, "check file center folder")
				return
			}
			if row.Deleted || row.Kind != "folder" || row.Space != view {
				failure(w, http.StatusNotFound, "文件夹不存在")
				return
			}
		}
		conditions = `f.deleted_at IS NULL AND f.space=$3 AND f.parent_id IS NOT DISTINCT FROM NULLIF($4,'')::uuid
		    AND (f.space='department' OR f.uploaded_by=$2 OR $4<>'')`
	case "recent":
		conditions = "f.deleted_at IS NULL AND v.touched_at IS NOT NULL"
	case "favorites":
		conditions = "f.deleted_at IS NULL AND EXISTS (SELECT 1 FROM pilot_file_favorite fav WHERE fav.file_id=f.id AND fav.member=$2)"
	case "shared":
		conditions = "f.deleted_at IS NULL AND f.uploaded_by=$2 AND (EXISTS (SELECT 1 FROM pilot_file_share sh WHERE sh.file_id=f.id) OR EXISTS (SELECT 1 FROM pilot_file_grant g WHERE g.file_id=f.id AND g.level<>'deny'))"
	case "received":
		conditions = "f.deleted_at IS NULL AND f.uploaded_by<>$2 AND (EXISTS (SELECT 1 FROM pilot_file_share sh WHERE sh.file_id=f.id AND sh.member=$2) OR EXISTS (SELECT 1 FROM pilot_file_grant g WHERE g.file_id=f.id AND g.level<>'deny' AND (g.subject_type='department' OR g.subject=(SELECT code FROM pilot_directory_person WHERE name=$2))))"
	case "trash":
		conditions = "f.deleted_at IS NOT NULL AND f.trash_root=f.id AND f.uploaded_by=$2"
	default:
		failure(w, http.StatusBadRequest, "请选择文件视图")
		return
	}
	if req.URL.Query().Has("page") {
		s.fileCenterPage(w, req, user, view, parent, conditions)
		return
	}
	query := `SELECT ` + fileCenterFields + ` FROM pilot_file f ` + fileCenterJoin + `
	    LEFT JOIN pilot_file_visit v ON v.file_id=f.id AND v.member=$2
	    WHERE ` + fileCenterVisible + ` AND ` + conditions +
		` AND ($3::text IS NOT NULL AND $4::text IS NOT NULL)
		   ORDER BY CASE WHEN $3='recent' THEN v.touched_at END DESC NULLS LAST, f.modified_at DESC,f.id LIMIT 120`
	rows, err := s.db.Query(req.Context(), query, user.Department, user.Name, view, parent)
	if err != nil {
		unavailable(w, "list file center")
		return
	}
	files, err := pgx.CollectRows(rows, pgx.RowToStructByPos[fileEntry])
	if err != nil {
		unavailable(w, "decode file center")
		return
	}
	reply(w, http.StatusOK, files)
}

type fileAudit struct {
	IP        string    `json:"ip,omitempty"`
	Result    string    `json:"result"`
	Actor     string    `json:"actor"`
	Action    string    `json:"action"`
	CreatedAt time.Time `json:"createdAt"`
}

func saveVisit(ctx context.Context, tx pgx.Tx, id, actor string) error {
	_, err := tx.Exec(ctx, `INSERT INTO pilot_file_visit (file_id,member) VALUES ($1::uuid,$2)
	    ON CONFLICT(file_id,member) DO UPDATE SET touched_at=clock_timestamp()`, id, actor)
	return err
}

func (s service) fileCenterDetail(w http.ResponseWriter, req *http.Request, user cases.Identity) {
	ctx := req.Context()
	entry, err := pickFile(ctx, s.db, user, chi.URLParam(req, "id"))
	if err != nil {
		respondFileError(w, err, "read file center detail")
		return
	}
	type member struct {
		Name string `json:"name"`
		Code string `json:"code"`
	}
	var members []member
	var activity []fileAudit
	var location []string
	var permissions fileAccess
	err = pgx.BeginFunc(ctx, s.db, func(tx pgx.Tx) error {
		var err error
		permissions, err = readFilePermissions(ctx, tx, entry.ID, user, entry.CanManage)
		if err != nil || !permissions.allows(authorization.PreviewFile) {
			if err != nil {
				return err
			}
			return errFileScope
		}
		if entry.Space == "department" || entry.CanManage {
			rows, err := tx.Query(ctx, `WITH RECURSIVE chain(id,parent_id,name,depth) AS (
			    SELECT f.id,f.parent_id,f.name,0 FROM pilot_file f
			    CROSS JOIN LATERAL pilot_file_access(f.id,$2,$3) access
			    WHERE f.id=NULLIF($1,'')::uuid AND access.level<>'deny'
			    UNION ALL
			    SELECT f.id,f.parent_id,f.name,c.depth+1 FROM pilot_file f JOIN chain c ON f.id=c.parent_id
			    CROSS JOIN LATERAL pilot_file_access(f.id,$2,$3) access WHERE access.level<>'deny'
			) SELECT name FROM chain ORDER BY depth DESC`, entry.Parent, user.Department, user.Name)
			if err != nil {
				return err
			}
			location, err = pgx.CollectRows(rows, pgx.RowTo[string])
			if err != nil {
				return err
			}
		}
		if entry.Kind == "folder" && !entry.Deleted {
			if err := tx.QueryRow(ctx, descendants+`SELECT COALESCE(sum(COALESCE(f.object_size,octet_length(f.contents))),0) FROM tree t
			    JOIN pilot_file f ON t.id=f.id`, entry.ID).Scan(&entry.Size); err != nil {
				return err
			}
		}
		if !entry.Deleted {
			if err := saveVisit(ctx, tx, entry.ID, user.Name); err != nil {
				return err
			}
		}
		query := `SELECT p.name,p.code FROM pilot_directory_person p
		    WHERE p.department=$2 AND (p.name=$3 OR EXISTS (SELECT 1 FROM pilot_file_share sh WHERE sh.file_id=$1::uuid AND sh.member=p.name))
		    ORDER BY p.code`
		if entry.Space == "department" {
			query = `SELECT p.name,p.code FROM pilot_directory_person p
			    WHERE $1::text IS NOT NULL AND p.department=$2 AND $3::text IS NOT NULL ORDER BY p.code`
		}
		rows, err := tx.Query(ctx, query, entry.ID, user.Department, entry.Creator)
		if err != nil {
			return err
		}
		members, err = pgx.CollectRows(rows, pgx.RowToStructByPos[member])
		if err != nil {
			return err
		}
		rows, err = tx.Query(ctx, `SELECT CASE WHEN $3 THEN COALESCE(host(source_ip),'') ELSE '' END, result, actor, action, created_at FROM pilot_audit
		  WHERE department=$1 AND target=$2 ORDER BY created_at DESC LIMIT 60`, user.Department, entry.ID, entry.CanManage)
		if err != nil {
			return err
		}
		activity, err = pgx.CollectRows(rows, pgx.RowToStructByPos[fileAudit])
		return err
	})
	if err != nil {
		respondFileError(w, err, "detail file metadata")
		return
	}
	reply(w, http.StatusOK, map[string]any{"file": entry, "members": members, "activity": activity, "location": location, "permissions": permissions})
}

func destination(ctx context.Context, tx pgx.Tx, user cases.Identity, space, parent string) error {
	if space != "department" && space != "personal" {
		return errFileTree
	}
	if parent == "" {
		return nil
	}
	entry, err := pickFile(ctx, tx, user, parent)
	if err != nil {
		return err
	}
	if entry.Deleted || entry.Kind != "folder" || entry.Space != space {
		return errFileTree
	}
	access, err := loadFileAccess(ctx, tx, parent, user)
	if err != nil {
		return err
	}
	if (access.PolicyID != "" || space == "personal") && !access.allows(authorization.EditFile) {
		return errFileScope
	}
	return nil
}

func uniqueName(ctx context.Context, tx pgx.Tx, user cases.Identity, space, parent, name, ignore string) error {
	var exists bool
	err := tx.QueryRow(ctx, `SELECT EXISTS (SELECT 1 FROM pilot_file WHERE department=$1 AND space=$2
	    AND (space='department' OR uploaded_by=$3) AND parent_id IS NOT DISTINCT FROM NULLIF($4,'')::uuid
	    AND lower(name)=lower($5) AND deleted_at IS NULL AND id::text<>$6)`, user.Department, space, user.Name, parent, name, ignore).Scan(&exists)
	if err != nil {
		return err
	}
	if exists {
		return errFileConflict
	}
	return nil
}

func (s service) checkFileDestination(ctx context.Context, tx pgx.Tx, user cases.Identity, space, parent, name string) error {
	if err := destination(ctx, tx, user, space, parent); err != nil {
		return err
	}
	return uniqueName(ctx, tx, user, space, parent, name, "")
}

func (s service) addCenterEntry(w http.ResponseWriter, req *http.Request, user cases.Identity, space, parent, name, kind string, content fileContent, requestKey string) {
	name = strings.TrimSpace(name)
	if !validFilename(name) {
		failure(w, http.StatusBadRequest, "请输入有效的名称")
		return
	}
	ctx := req.Context()
	id := newUUID().String()
	status := http.StatusCreated
	err := pgx.BeginFunc(ctx, s.db, func(tx pgx.Tx) error {
		if _, err := tx.Exec(ctx, "SELECT pg_advisory_xact_lock($1)", storageLock); err != nil {
			return err
		}
		if requestKey != "" {
			receipt, err := findUploadReceipt(ctx, tx, requestKey)
			if err == nil {
				if !receipt.matches(user.Department, space, parent, name) || !bytes.Equal(receipt.digest, content.Digest) {
					return errFileUploadConflict
				}
				id, status = receipt.fileID, http.StatusOK
				return verifiedUploadReceipt(ctx, tx, user, receipt)
			}
			if !errors.Is(err, pgx.ErrNoRows) {
				return err
			}
		}
		if err := s.checkFileDestination(ctx, tx, user, space, parent, name); err != nil {
			return err
		}
		if err := s.checkDepartmentFileQuota(ctx, tx, user.Department, content.byteSize()); err != nil {
			return err
		}
		if content.Object != "" {
			if err := s.recheckUploadAccount(req, tx, user); err != nil {
				return err
			}
			if err := consumeFileObject(ctx, tx, content.Object); err != nil {
				return err
			}
		}
		_, err := tx.Exec(ctx, `INSERT INTO pilot_file (id,department,space,parent_id,name,kind,uploaded_by,modified_by,contents,object_key,object_size)
		    VALUES ($1::uuid,$2,$3,NULLIF($4,'')::uuid,$5,$6,$7,$7,$8,NULLIF($9,''),NULLIF($10,0))`,
			id, user.Department, space, parent, name, kind, user.Name, content.Bytes, content.Object, content.Size)
		if err != nil {
			return err
		}
		if requestKey != "" {
			if _, err := tx.Exec(ctx, `INSERT INTO pilot_file_upload_request
				(formal, account_code, request_id, file_id, department, space, parent, name, digest)
				VALUES ($1,$2,$3::uuid,$4::uuid,$5,$6,$7,$8,$9)`,
				formalIdentity(ctx), accountAccess(ctx).Code, requestKey, id, user.Department, space, parent, name, content.Digest); err != nil {
				return err
			}
		}
		action := "file_upload"
		if kind == "folder" {
			action = "file_folder_create"
		}
		return audit(ctx, tx, user, action, id)
	})
	if err != nil {
		respondFileError(w, err, "add file center entry")
		return
	}
	reply(w, status, map[string]string{"id": id})
}

func (s service) fileCenterUpload(w http.ResponseWriter, req *http.Request, user cases.Identity) {
	params := req.URL.Query()
	requestKey, ok := fileUploadKey(w, req, false)
	if !ok {
		return
	}
	if (req.ContentLength > fileLimit && s.filesConfig.bucket != nil) || (req.ContentLength > 0 && s.filesConfig.mounted != nil) {
		s.uploadFileObject(w, req, user, params.Get("view"), params.Get("parent"), params.Get("name"), requestKey)
		return
	}
	contents, err := io.ReadAll(http.MaxBytesReader(w, req.Body, fileLimit))
	var tooLarge *http.MaxBytesError
	if errors.As(err, &tooLarge) {
		failure(w, http.StatusRequestEntityTooLarge, "当前请求的上传限额为 5 MB")
		return
	}
	if err != nil || len(contents) == 0 {
		failure(w, http.StatusBadRequest, "请选择可读取的非空文件")
		return
	}
	content := fileContent{Bytes: contents}
	if requestKey != "" {
		digest := sha256.Sum256(contents)
		content.Digest = digest[:]
	}
	s.addCenterEntry(w, req, user, params.Get("view"), params.Get("parent"), params.Get("name"), "file", content, requestKey)
}

func (s service) fileCenterFolder(w http.ResponseWriter, req *http.Request, user cases.Identity) {
	var input struct {
		Name   string `json:"name"`
		View   string `json:"view"`
		Parent string `json:"parent"`
	}
	if !readJSON(w, req, &input) {
		return
	}
	s.addCenterEntry(w, req, user, input.View, input.Parent, input.Name, "folder", fileContent{}, "")
}

func (s service) fileCenterFavorite(w http.ResponseWriter, req *http.Request, user cases.Identity) {
	var input struct {
		Favorite bool `json:"favorite"`
	}
	if !readJSON(w, req, &input) {
		return
	}
	ctx := req.Context()
	entry, err := pickFile(ctx, s.db, user, chi.URLParam(req, "id"))
	if err != nil || entry.Deleted {
		if err == nil {
			err = pgx.ErrNoRows
		}
		respondFileError(w, err, "find file preference")
		return
	}
	statement := `DELETE FROM pilot_file_favorite WHERE file_id=$1::uuid AND member=$2`
	if input.Favorite {
		statement = `INSERT INTO pilot_file_favorite VALUES($1::uuid,$2) ON CONFLICT DO NOTHING`
	}
	if _, err = s.db.Exec(ctx, statement, entry.ID, user.Name); err != nil {
		unavailable(w, "update favorite")
		return
	}
	reply(w, http.StatusOK, map[string]bool{"ok": true})
}

func (s service) fileCenterShares(w http.ResponseWriter, req *http.Request, user cases.Identity) {
	var input struct {
		Members []string `json:"members"`
	}
	if !readJSON(w, req, &input) {
		return
	}
	if len(input.Members) > 30 {
		failure(w, http.StatusBadRequest, "请选择有效的协作者")
		return
	}
	ctx := req.Context()
	err := pgx.BeginFunc(ctx, s.db, func(tx pgx.Tx) error {
		if _, err := tx.Exec(ctx, "SELECT pg_advisory_xact_lock($1)", storageLock); err != nil {
			return err
		}
		entry, err := pickFile(ctx, tx, user, chi.URLParam(req, "id"))
		if err != nil {
			return err
		}
		facts := authorization.File{Owner: entry.CanManage, Deleted: entry.Deleted, Kind: entry.Kind, Space: entry.Space}
		if !facts.Allows(authorization.SharePersonalFile) {
			return errFileScope
		}
		if err := tx.QueryRow(ctx, "SELECT policy_id IS NOT NULL FROM pilot_file_access($1::uuid,$2,$3)",
			entry.ID, user.Department, user.Name).Scan(&facts.CustomPolicy); err != nil {
			return err
		}
		if !facts.Allows(authorization.SharePersonalFile) {
			return errFileScope
		}
		if _, err := tx.Exec(ctx, "DELETE FROM pilot_file_share WHERE file_id=$1::uuid", entry.ID); err != nil {
			return err
		}
		for _, code := range input.Members {
			var member string
			if err := tx.QueryRow(ctx, `SELECT name FROM pilot_directory_person WHERE code=$1 AND department=$2 AND name<>$3`,
				code, user.Department, user.Name).Scan(&member); err != nil {
				if errors.Is(err, pgx.ErrNoRows) {
					return errFileScope
				}
				return err
			}
			if _, err := tx.Exec(ctx, "INSERT INTO pilot_file_share VALUES ($1::uuid,$2) ON CONFLICT DO NOTHING", entry.ID, member); err != nil {
				return err
			}
		}
		return audit(ctx, tx, user, "file_share", entry.ID)
	})
	if err != nil {
		respondFileError(w, err, "change file collaborators")
		return
	}
	reply(w, http.StatusOK, map[string]bool{"ok": true})
}

func (s service) fileCenterAction(w http.ResponseWriter, req *http.Request, user cases.Identity) {
	var input struct {
		Action string   `json:"action"`
		IDs    []string `json:"ids"`
		Parent string   `json:"parent"`
	}
	if !readJSON(w, req, &input) {
		return
	}
	if len(input.IDs) == 0 || len(input.IDs) > 30 || !slices.Contains([]string{"move", "copy", "trash", "restore"}, input.Action) {
		failure(w, http.StatusBadRequest, "请选择文件和有效的批量操作")
		return
	}
	ctx := req.Context()
	err := pgx.BeginFunc(ctx, s.db, func(tx pgx.Tx) error {
		if _, err := tx.Exec(ctx, "SELECT pg_advisory_xact_lock($1)", storageLock); err != nil {
			return err
		}
		for _, id := range input.IDs {
			entry, err := pickFile(ctx, tx, user, id)
			if err != nil {
				return err
			}
			facts := authorization.File{Owner: entry.CanManage, Deleted: entry.Deleted, Restore: input.Action == "restore"}
			if !facts.Allows(authorization.ManageFileEntry) {
				return errFileScope
			}
			if err := s.applyFileAction(ctx, tx, user, entry, input.Action, input.Parent); err != nil {
				return err
			}
		}
		return nil
	})
	if err != nil {
		respondFileError(w, err, "apply file action")
		return
	}
	reply(w, http.StatusOK, map[string]bool{"ok": true})
}

const descendants = `WITH RECURSIVE tree(id,depth) AS (
    SELECT id,0 FROM pilot_file WHERE id=$1::uuid
    UNION ALL SELECT f.id,t.depth+1 FROM pilot_file f JOIN tree t ON f.parent_id=t.id WHERE f.deleted_at IS NULL
)`

func (s service) applyFileAction(ctx context.Context, tx pgx.Tx, user cases.Identity, entry fileEntry, action, parent string) error {
	switch action {
	case "trash":
		var foreign bool
		if err := tx.QueryRow(ctx, descendants+`SELECT EXISTS (SELECT 1 FROM pilot_file f JOIN tree t ON f.id=t.id
		    WHERE f.uploaded_by<>$2)`, entry.ID, user.Name).Scan(&foreign); err != nil {
			return err
		}
		if foreign {
			return errFileScope
		}
		if _, err := tx.Exec(ctx, descendants+`UPDATE pilot_file SET deleted_at=now(),trash_root=$1::uuid
		    WHERE id IN (SELECT id FROM tree)`, entry.ID); err != nil {
			return err
		}
	case "restore":
		if err := destination(ctx, tx, user, entry.Space, entry.Parent); err != nil {
			return err
		}
		if err := uniqueName(ctx, tx, user, entry.Space, entry.Parent, entry.Name, entry.ID); err != nil {
			return err
		}
		updated, err := tx.Exec(ctx, `UPDATE pilot_file SET deleted_at=NULL,trash_root=NULL,modified_at=clock_timestamp(),modified_by=$2
		    WHERE trash_root=$1::uuid`, entry.ID, user.Name)
		if err != nil {
			return err
		}
		if updated.RowsAffected() == 0 {
			return pgx.ErrNoRows
		}
	default:
		if err := destination(ctx, tx, user, entry.Space, parent); err != nil {
			return err
		}
		var inside, foreign bool
		if err := tx.QueryRow(ctx, descendants+`SELECT EXISTS (SELECT 1 FROM tree WHERE id::text=$2),
		    EXISTS (SELECT 1 FROM tree t JOIN pilot_file f ON f.id=t.id WHERE f.uploaded_by<>$3)`,
			entry.ID, parent, user.Name).Scan(&inside, &foreign); err != nil {
			return err
		}
		if inside {
			return errFileTree
		}
		if foreign {
			return errFileScope
		}
		// Preserve inherited restrictions when moving or copying a subtree.
		var restricted bool
		if err := tx.QueryRow(ctx, descendants+`SELECT EXISTS (
		    SELECT 1 FROM tree t CROSS JOIN LATERAL pilot_file_access(t.id,$2,$3) access
		    WHERE access.policy_id IS NOT NULL)`, entry.ID, user.Department, user.Name).Scan(&restricted); err != nil {
			return err
		}
		if restricted {
			return errRestrictedTransfer
		}
		name := entry.Name
		if action == "copy" && parent == entry.Parent {
			name = "副本-" + newUUID().String()[:6] + "-" + name
		}
		if err := uniqueName(ctx, tx, user, entry.Space, parent, name, entry.ID); err != nil {
			return err
		}
		if action == "move" {
			if _, err := tx.Exec(ctx, "UPDATE pilot_file SET parent_id=NULLIF($2,'')::uuid,modified_by=$3,modified_at=clock_timestamp() WHERE id=$1::uuid",
				entry.ID, parent, user.Name); err != nil {
				return err
			}
		} else {
			if err := s.copyFileTree(ctx, tx, user, entry, parent, name); err != nil {
				return err
			}
		}
	}
	return audit(ctx, tx, user, "file_"+action, entry.ID)
}

func (s service) copyFileTree(ctx context.Context, tx pgx.Tx, user cases.Identity, entry fileEntry, parent, name string) error {
	type node struct {
		ID     string
		Parent string
		Size   int64
	}
	rows, err := tx.Query(ctx, descendants+`SELECT f.id::text,COALESCE(f.parent_id::text,''),
	    COALESCE(f.object_size,octet_length(f.contents),0) FROM tree t
	    JOIN pilot_file f ON f.id=t.id ORDER BY t.depth,f.id`, entry.ID)
	if err != nil {
		return err
	}
	nodes, err := pgx.CollectRows(rows, pgx.RowToStructByPos[node])
	if err != nil {
		return err
	}
	var size int64
	for _, node := range nodes {
		size += node.Size
	}
	if err := s.checkDepartmentFileQuota(ctx, tx, user.Department, size); err != nil {
		return err
	}
	copies := make(map[string]string, len(nodes))
	for _, node := range nodes {
		id := newUUID().String()
		parentID, override := copies[node.Parent], ""
		if node.ID == entry.ID {
			parentID, override = parent, name
		}
		_, err := tx.Exec(ctx, `INSERT INTO pilot_file(id,department,space,parent_id,name,kind,uploaded_by,modified_by,contents,object_key,object_size)
		  SELECT $1::uuid,department,space,NULLIF($2,'')::uuid,COALESCE(NULLIF($3,''),name),kind,$4,$4,contents,object_key,object_size FROM pilot_file WHERE id=$5::uuid`,
			id, parentID, override, user.Name, node.ID)
		if err != nil {
			return err
		}
		copies[node.ID] = id
		if err := audit(ctx, tx, user, "file_copy_create", id); err != nil {
			return err
		}
	}
	return nil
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
	ctx := req.Context()
	var output bytes.Buffer
	bundle := zip.NewWriter(&output)
	names := map[string]bool{}
	err := pgx.BeginFunc(ctx, s.db, func(tx pgx.Tx) error {
		if _, err := tx.Exec(ctx, "SELECT pg_advisory_xact_lock_shared($1)", storageLock); err != nil {
			return err
		}
		total := 0
		for _, id := range input.IDs {
			entry, err := pickFile(ctx, tx, user, id)
			if err != nil {
				return err
			}
			facts := authorization.File{Download: entry.CanDownload, Deleted: entry.Deleted, Kind: entry.Kind}
			if !facts.Allows(authorization.BulkDownloadFile) {
				return errFileScope
			}
			var watermark bool
			if err := tx.QueryRow(ctx, "SELECT watermark FROM pilot_file_access($1::uuid,$2,$3)",
				entry.ID, user.Department, user.Name).Scan(&watermark); err != nil {
				return err
			}
			if watermark {
				return errIndividualDownload
			}
			if !validFilename(entry.Name) {
				return errFileScope
			}
			name := entry.Name
			if names[strings.ToLower(name)] {
				name = entry.ID[:8] + "-" + name
			}
			names[strings.ToLower(name)] = true
			total += int(entry.Size)
			if total > 40<<20 {
				return errQuota
			}
			var content fileContent
			if err := tx.QueryRow(ctx, `SELECT contents,COALESCE(object_key,''),COALESCE(object_size,0)
				FROM pilot_file WHERE id=$1::uuid`, entry.ID).Scan(&content.Bytes, &content.Object, &content.Size); err != nil {
				return err
			}
			body, err := s.openFileContent(ctx, content)
			if err != nil {
				return err
			}
			file, err := bundle.Create(name)
			if err == nil {
				_, err = io.Copy(file, body)
			}
			body.Close()
			if err != nil {
				return err
			}
			if err := saveVisit(ctx, tx, entry.ID, user.Name); err != nil {
				return err
			}
			if err := audit(ctx, tx, user, "file_download", entry.ID); err != nil {
				return err
			}
		}
		return bundle.Close()
	})
	if errors.Is(err, errQuota) {
		failure(w, http.StatusConflict, "批量下载合计不能超过 40 MB")
		return
	}
	if err != nil {
		respondFileError(w, err, "download file bundle")
		return
	}
	w.Header().Set("Content-Type", "application/zip")
	w.Header().Set("Content-Disposition", mime.FormatMediaType("attachment", map[string]string{"filename": "文件批量下载.zip"}))
	_, _ = w.Write(output.Bytes())
}
