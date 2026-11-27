package pilot

import (
	"context"
	"errors"
	"mime"
	"net/http"
	"strconv"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5"

	"workbench.local/workbench/internal/authorization"
	"workbench.local/workbench/internal/cases"
	"workbench.local/workbench/internal/files/pdfdoc"
	"workbench.local/workbench/internal/files/preview"
)

type chatAttachment struct {
	name, media, memberCode string
	content                 fileContent
	watermark               bool
}

func (s service) chatAttachment(w http.ResponseWriter, req *http.Request, user cases.Identity) {
	s.serveChatAttachment(w, req, user, false)
}

func (s service) chatAttachmentPreview(w http.ResponseWriter, req *http.Request, user cases.Identity) {
	s.serveChatAttachment(w, req, user, true)
}

func (s service) serveChatAttachment(w http.ResponseWriter, req *http.Request, user cases.Identity, viewing bool) {
	thread, ok := s.requestedThread(w, req, user)
	if !ok {
		return
	}
	rawID := chi.URLParam(req, "messageID")
	id, err := strconv.ParseInt(rawID, 10, 64)
	if err != nil || id < 1 {
		failure(w, http.StatusNotFound, "附件不存在")
		return
	}
	page := 0
	if raw := req.URL.Query().Get("page"); viewing && raw != "" {
		page, err = strconv.Atoi(raw)
		if err != nil || page < 1 || page > pdfdoc.MaxPages {
			failure(w, http.StatusBadRequest, "请选择有效页码")
			return
		}
	}
	permission := authorization.DownloadAttachment
	if viewing {
		permission = authorization.PreviewAttachment
	}
	ctx, cancel := context.WithTimeout(req.Context(), 12*time.Second)
	defer cancel()
	var attachment chatAttachment
	err = pgx.BeginFunc(ctx, s.db, func(tx pgx.Tx) error {
		code, access, err := activeChatAccess(ctx, tx, user)
		if err != nil {
			return err
		}
		if thread.sqlKey == "group" {
			cutoff, err := lockGroupMembership(ctx, tx, thread.Key)
			if err != nil {
				return err
			}
			thread.visibleAfter = cutoff
		}
		if !access.allows(permission) {
			return errCommunicationForbidden
		}
		attachment.memberCode, attachment.watermark = code, access.Watermark
		query := `SELECT a.name, a.media_type, a.contents, COALESCE(a.object_key,''), COALESCE(a.object_size,octet_length(a.contents)) FROM pilot_message m
		    JOIN pilot_chat_attachment a ON a.message_id=m.id WHERE ` + chatThreadFilter + ` AND m.id=$4`
		if err := tx.QueryRow(ctx, query, thread.storage, thread.sqlKey, thread.visibleAfter, id).
			Scan(&attachment.name, &attachment.media, &attachment.content.Bytes, &attachment.content.Object, &attachment.content.Size); err != nil {
			return err
		}
		if viewing {
			return nil
		}
		return audit(ctx, tx, user, "chat_attachment_read", rawID)
	})
	if err != nil {
		respondChatAttachmentError(w, err)
		return
	}
	contents, err := s.loadFileContent(ctx, attachment.content, fileLimit)
	if err != nil {
		respondChatAttachmentError(w, err)
		return
	}
	if !viewing {
		w.Header().Set("Content-Disposition", mime.FormatMediaType("attachment", map[string]string{"filename": attachment.name}))
		w.Header().Set("Content-Type", "application/octet-stream")
		_, _ = w.Write(contents)
		return
	}

	pages := 1
	var rendered []byte
	mark := ""
	if attachment.watermark {
		zone := time.FixedZone("CST", 8*60*60)
		mark = attachment.memberCode + " | " + time.Now().In(zone).Format("2006-01-02 15:04:05 -07:00")
	}
	if attachment.media == "application/pdf" {
		if page == 0 {
			pages, err = pdfEngine.Info(ctx, contents)
		} else {
			rendered, err = pdfEngine.Page(ctx, contents, page, 1400, mark)
		}
	} else if isChatImage(attachment.media) && page <= 1 {
		if page == 1 {
			rendered, err = preview.Image(ctx, contents, mark)
		}
	} else {
		err = preview.ErrImage
	}
	if err == nil {
		err = pgx.BeginFunc(ctx, s.db, func(tx pgx.Tx) error {
			_, current, err := activeChatAccess(ctx, tx, user)
			if err != nil {
				return err
			}
			if thread.sqlKey == "group" {
				cutoff, err := lockGroupMembership(ctx, tx, thread.Key)
				if err != nil {
					return err
				}
				if id <= cutoff {
					return pgx.ErrNoRows
				}
			}
			if !current.allows(authorization.PreviewAttachment) || current.Watermark != attachment.watermark {
				return errCommunicationForbidden
			}
			if page > 0 {
				return audit(ctx, tx, user, "chat_attachment_preview", rawID)
			}
			return nil
		})
	}
	if err != nil {
		respondChatAttachmentError(w, err)
		return
	}
	if page == 0 {
		reply(w, http.StatusOK, map[string]any{"pages": pages, "watermark": attachment.watermark})
		return
	}
	w.Header().Set("Content-Type", "image/jpeg")
	_, _ = w.Write(rendered)
}

func isChatImage(media string) bool {
	switch media {
	case "image/png", "image/jpeg", "image/gif", "image/webp":
		return true
	default:
		return false
	}
}

func respondChatAttachmentError(w http.ResponseWriter, err error) {
	switch {
	case errors.Is(err, pgx.ErrNoRows):
		failure(w, http.StatusNotFound, "附件不存在")
	case errors.Is(err, errCommunicationForbidden):
		failure(w, http.StatusForbidden, "当前账号没有此附件操作权限")
	case errors.Is(err, preview.ErrImage), errors.Is(err, pdfdoc.ErrDocument):
		failure(w, http.StatusUnsupportedMediaType, "附件无法在线预览，请检查格式、尺寸或 PDF 页数")
	default:
		unavailable(w, "read chat attachment")
	}
}
