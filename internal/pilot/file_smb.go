package pilot

import (
	"errors"
	"io"
	"mime"
	"net/http"
	"os"
	"path"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"

	"workbench.local/workbench/internal/cases"
)

type smbMount struct {
	directory string
	writable  bool
}

func authorizedMount(user cases.Identity) smbMount {
	if user.Department == "team-a" {
		return smbMount{directory: os.Getenv("WB_SMB_TEAM_A_PATH"), writable: os.Getenv("WB_SMB_TEAM_A_WRITE") == "1"}
	}
	if user.Department == "team-b" {
		return smbMount{directory: os.Getenv("WB_SMB_TEAM_B_PATH"), writable: os.Getenv("WB_SMB_TEAM_B_WRITE") == "1"}
	}
	return smbMount{}
}

func smbRelative(value string) (string, bool) {
	if value == "" {
		return ".", true
	}
	if len(value) > 2048 {
		return "", false
	}
	for _, part := range strings.Split(value, "/") {
		if !validFilename(part) {
			return "", false
		}
	}
	return value, true
}

type smbFile struct {
	Name       string    `json:"name"`
	Path       string    `json:"path"`
	Kind       string    `json:"kind"`
	Size       int64     `json:"size"`
	ModifiedAt time.Time `json:"modifiedAt"`
}

func (s service) smbList(w http.ResponseWriter, req *http.Request, user cases.Identity) {
	mount := authorizedMount(user)
	items := make([]smbFile, 0)
	if mount.directory == "" {
		reply(w, http.StatusOK, map[string]any{"configured": false, "writable": false, "items": items})
		return
	}
	directory, ok := smbRelative(req.URL.Query().Get("path"))
	if !ok {
		failure(w, http.StatusBadRequest, "目录路径无效")
		return
	}
	root, err := os.OpenRoot(mount.directory)
	if err != nil {
		unavailable(w, "open assigned SMB mount")
		return
	}
	defer root.Close()
	folder, err := root.Open(directory)
	if err != nil {
		failure(w, http.StatusNotFound, "共享目录不存在")
		return
	}
	defer folder.Close()
	entries, err := folder.ReadDir(501)
	if err != nil && !errors.Is(err, io.EOF) {
		failure(w, http.StatusNotFound, "共享目录不存在")
		return
	}
	for _, entry := range entries {
		if len(items) == 500 {
			break
		}
		if !validFilename(entry.Name()) || entry.Type()&os.ModeSymlink != 0 {
			continue
		}
		info, err := entry.Info()
		if err != nil {
			continue
		}
		kind := "file"
		if info.IsDir() {
			kind = "folder"
		} else if !info.Mode().IsRegular() {
			continue
		}
		items = append(items, smbFile{Name: info.Name(), Path: path.Join(directory, info.Name()), Kind: kind, Size: info.Size(), ModifiedAt: info.ModTime()})
	}
	reply(w, http.StatusOK, map[string]any{"configured": true, "writable": mount.writable, "items": items, "limited": len(entries) > 500})
}

func (s service) smbDownload(w http.ResponseWriter, req *http.Request, user cases.Identity) {
	s.smbContent(w, req, user, false)
}

func (s service) smbPreview(w http.ResponseWriter, req *http.Request, user cases.Identity) {
	s.smbContent(w, req, user, true)
}

func (s service) smbContent(w http.ResponseWriter, req *http.Request, user cases.Identity, preview bool) {
	mount := authorizedMount(user)
	relative, ok := smbRelative(req.URL.Query().Get("path"))
	if !ok || relative == "." {
		failure(w, http.StatusBadRequest, "文件路径无效")
		return
	}
	if mount.directory == "" {
		failure(w, http.StatusNotFound, "未配置可访问的 SMB 目录")
		return
	}
	root, err := os.OpenRoot(mount.directory)
	if err != nil {
		unavailable(w, "open assigned SMB mount")
		return
	}
	defer root.Close()
	metadata, err := root.Stat(relative)
	if err != nil || !metadata.Mode().IsRegular() {
		failure(w, http.StatusNotFound, "共享文件不存在")
		return
	}
	file, err := root.Open(relative)
	if err != nil {
		failure(w, http.StatusNotFound, "共享文件不存在")
		return
	}
	defer file.Close()
	info, err := file.Stat()
	if err != nil || !info.Mode().IsRegular() {
		failure(w, http.StatusNotFound, "共享文件不存在")
		return
	}
	if preview {
		format := textPreviewFormat(info.Name())
		if format == "" {
			respondFileError(w, errUnsupportedTextPreview, "preview SMB file")
			return
		}
		result, err := readTextFilePreview(file, info.Size(), format)
		if err != nil {
			unavailable(w, "preview SMB file")
			return
		}
		if err := audit(req.Context(), s.db, user, "smb_view", relative); err != nil {
			unavailable(w, "audit SMB preview")
			return
		}
		result.CanDownload = true
		w.Header().Set("Cache-Control", "no-store")
		reply(w, http.StatusOK, result)
		return
	}
	if err := audit(req.Context(), s.db, user, "smb_download", relative); err != nil {
		unavailable(w, "audit SMB download")
		return
	}
	w.Header().Set("Content-Disposition", mime.FormatMediaType("attachment", map[string]string{"filename": info.Name()}))
	w.Header().Set("Content-Type", "application/octet-stream")
	http.ServeContent(w, req, info.Name(), info.ModTime(), file)
}

func (s service) smbCreate(w http.ResponseWriter, req *http.Request, user cases.Identity) {
	mount := authorizedMount(user)
	if mount.directory == "" || !mount.writable {
		failure(w, http.StatusForbidden, "当前 SMB 目录为只读或尚未配置")
		return
	}
	directory, ok := smbRelative(req.URL.Query().Get("path"))
	name := strings.TrimSpace(req.URL.Query().Get("name"))
	if !ok || !validFilename(name) {
		failure(w, http.StatusBadRequest, "目录或名称无效")
		return
	}
	root, err := os.OpenRoot(mount.directory)
	if err != nil {
		unavailable(w, "open assigned SMB mount")
		return
	}
	defer root.Close()
	relative := path.Join(directory, name)
	action := "smb_folder_create"
	if req.URL.Query().Get("kind") == "folder" {
		err = root.Mkdir(relative, 0770)
	} else {
		action = "smb_upload"
		contents, readErr := io.ReadAll(http.MaxBytesReader(w, req.Body, fileLimit))
		if readErr != nil || len(contents) == 0 {
			failure(w, http.StatusBadRequest, "请选择非空文件，单个文件限 5 MB")
			return
		}
		var file *os.File
		file, err = root.OpenFile(relative, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0660)
		if err == nil {
			_, writeErr := file.Write(contents)
			err = errors.Join(writeErr, file.Close())
			if err != nil {
				_ = root.Remove(relative)
			}
		}
	}
	if errors.Is(err, os.ErrExist) {
		failure(w, http.StatusConflict, "目录中已有同名项")
		return
	}
	if err != nil {
		unavailable(w, "write assigned SMB mount")
		return
	}
	if err := audit(req.Context(), s.db, user, action, relative); err != nil {
		_ = root.Remove(relative)
		unavailable(w, "audit SMB write")
		return
	}
	reply(w, http.StatusCreated, map[string]string{"path": relative})
}

func (s service) smbActivity(w http.ResponseWriter, req *http.Request, user cases.Identity) {
	relative, ok := smbRelative(req.URL.Query().Get("path"))
	if !ok || relative == "." {
		failure(w, http.StatusBadRequest, "文件路径无效")
		return
	}
	if authorizedMount(user).directory == "" {
		failure(w, http.StatusNotFound, "未配置可访问的 SMB 目录")
		return
	}
	rows, err := s.db.Query(req.Context(), `SELECT '' AS ip,result,actor,action,created_at FROM pilot_audit
	    WHERE department=$1 AND target=$2 AND action IN ('smb_download','smb_upload','smb_folder_create')
	    ORDER BY created_at DESC LIMIT 15`, user.Department, relative)
	if err != nil {
		unavailable(w, "list SMB activity")
		return
	}
	items, err := pgx.CollectRows(rows, pgx.RowToStructByPos[fileAudit])
	if err != nil {
		unavailable(w, "decode SMB activity")
		return
	}
	reply(w, http.StatusOK, items)
}
