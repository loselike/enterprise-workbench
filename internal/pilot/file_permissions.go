package pilot

import (
	"context"
	"errors"
	"net"
	"net/http"
	"net/netip"
	"os"
	"slices"
	"strings"

	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5"

	"workbench.local/workbench/internal/authorization"
	"workbench.local/workbench/internal/cases"
)

var (
	errRestrictedTransfer = errors.New("restricted file transfer")
	errIndividualDownload = errors.New("single file download required")
)

type auditIPKey struct{}

func auditAddress(req *http.Request, trustedProxy string) string {
	peer, _, err := net.SplitHostPort(req.RemoteAddr)
	if err != nil {
		return ""
	}
	addr, err := netip.ParseAddr(peer)
	if err != nil {
		return ""
	}
	addr = addr.Unmap()
	if addr.String() == trustedProxy {
		forwarded := strings.Join(req.Header.Values("X-Forwarded-For"), ",")
		last := forwarded[strings.LastIndex(forwarded, ",")+1:]
		if client, err := netip.ParseAddr(strings.TrimSpace(last)); err == nil {
			return client.Unmap().String()
		}
	}
	return addr.String()
}

func withAuditIP(req *http.Request) *http.Request {
	return req.WithContext(context.WithValue(req.Context(), auditIPKey{}, auditAddress(req, os.Getenv("WB_TRUSTED_PROXY_IP"))))
}

func sourceIP(ctx context.Context) string {
	ip, _ := ctx.Value(auditIPKey{}).(string)
	return ip
}

type fileGrant struct {
	Type    string `json:"type"`
	Subject string `json:"subject"`
	Level   string `json:"level"`
}

type filePermissions struct {
	Inherit   bool        `json:"inherit"`
	Download  bool        `json:"download"`
	Print     bool        `json:"print"`
	Watermark bool        `json:"watermark"`
	Grants    []fileGrant `json:"grants"`
}

type fileAccess struct {
	filePermissions
	Level     string `json:"level"`
	PolicyID  string `json:"-"`
	Source    string `json:"source,omitempty"`
	CanManage bool   `json:"canManage"`
}

func (access fileAccess) allows(action authorization.FileAction) bool {
	return (authorization.File{Level: access.Level, Download: access.Download, Print: access.Print}).Allows(action)
}

func loadFileAccess(ctx context.Context, tx pgx.Tx, id string, user cases.Identity) (fileAccess, error) {
	var result fileAccess
	err := tx.QueryRow(ctx, `SELECT level, allow_download, allow_print, watermark, COALESCE(policy_id::text,'')
		FROM pilot_file_access($1::uuid,$2,$3)`, id, user.Department, user.Name).
		Scan(&result.Level, &result.Download, &result.Print, &result.Watermark, &result.PolicyID)
	if err != nil {
		return result, err
	}
	result.Inherit = result.PolicyID != id
	result.Grants = []fileGrant{}
	return result, nil
}

func readFilePermissions(ctx context.Context, tx pgx.Tx, id string, user cases.Identity, canManage bool) (fileAccess, error) {
	result, err := loadFileAccess(ctx, tx, id, user)
	result.CanManage = canManage
	if err != nil || result.PolicyID == "" {
		return result, err
	}
	if result.Inherit {
		var owner bool
		if err := tx.QueryRow(ctx, `SELECT name,uploaded_by=$2 FROM pilot_file WHERE id=$1::uuid`, result.PolicyID, user.Name).Scan(&result.Source, &owner); err != nil {
			return result, err
		}
		result.CanManage = (authorization.File{
			Owner: canManage, InheritedPolicy: true, PolicyOwner: owner,
		}).Allows(authorization.ManageFilePolicy)
	}
	if !result.CanManage {
		return result, nil
	}
	rows, err := tx.Query(ctx, `SELECT subject_type,subject,level FROM pilot_file_grant
		WHERE file_id=$1::uuid ORDER BY subject_type,subject`, result.PolicyID)
	if err == nil {
		result.Grants, err = pgx.CollectRows(rows, pgx.RowToStructByPos[fileGrant])
	}
	return result, err
}

func (s service) saveFilePermissions(w http.ResponseWriter, req *http.Request, user cases.Identity) {
	var input filePermissions
	if !readJSON(w, req, &input) {
		return
	}
	if len(input.Grants) > 30 {
		failure(w, http.StatusBadRequest, "最多可设置 30 条授权")
		return
	}
	id := chi.URLParam(req, "id")
	ctx := req.Context()
	err := pgx.BeginFunc(ctx, s.db, func(tx pgx.Tx) error {
		if _, err := tx.Exec(ctx, "SELECT pg_advisory_xact_lock($1)", storageLock); err != nil {
			return err
		}
		entry, err := pickFile(ctx, tx, user, id)
		if err != nil {
			return err
		}
		facts := authorization.File{Owner: entry.CanManage, Deleted: entry.Deleted}
		if !facts.Allows(authorization.ManageFilePolicy) {
			return errFileScope
		}
		// Resolve the effective ancestor before evaluating whether it may be replaced.
		access, err := loadFileAccess(ctx, tx, id, user)
		if err != nil {
			return err
		}
		if owner := access.PolicyID; owner != "" && owner != id {
			facts.InheritedPolicy = true
			if err := tx.QueryRow(ctx, "SELECT uploaded_by=$2 FROM pilot_file WHERE id=$1::uuid", owner, user.Name).Scan(&facts.PolicyOwner); err != nil {
				return err
			}
			if !facts.Allows(authorization.ManageFilePolicy) {
				return errFileScope
			}
		}
		if input.Inherit {
			if _, err := tx.Exec(ctx, "DELETE FROM pilot_file_policy WHERE file_id=$1::uuid", id); err != nil {
				return err
			}
			return audit(ctx, tx, user, "file_permissions", id)
		}
		if input.Watermark && entry.Kind == "file" && !isPDFName(entry.Name) {
			return errUnsupportedPDF
		}
		if _, err := tx.Exec(ctx, `INSERT INTO pilot_file_policy VALUES ($1::uuid,$2,$3,$4)
			ON CONFLICT (file_id) DO UPDATE SET allow_download=EXCLUDED.allow_download,
			allow_print=EXCLUDED.allow_print,watermark=EXCLUDED.watermark`,
			id, input.Download, input.Print, input.Watermark); err != nil {
			return err
		}
		if _, err := tx.Exec(ctx, "DELETE FROM pilot_file_grant WHERE file_id=$1::uuid", id); err != nil {
			return err
		}
		for _, grant := range input.Grants {
			if !slices.Contains([]string{"read", "edit", "deny"}, grant.Level) {
				return errFileScope
			}
			switch grant.Type {
			case "department":
				if grant.Subject != user.Department {
					return errFileScope
				}
			case "person":
				var allowed bool
				if err := tx.QueryRow(ctx, `SELECT EXISTS (SELECT 1 FROM pilot_directory_person
					WHERE code=$1 AND department=$2 AND name<>$3)`, grant.Subject, user.Department, user.Name).Scan(&allowed); err != nil {
					return err
				}
				if !allowed {
					return errFileScope
				}
			default:
				return errFileScope
			}
			if _, err := tx.Exec(ctx, "INSERT INTO pilot_file_grant VALUES ($1::uuid,$2,$3,$4) ON CONFLICT DO NOTHING",
				id, grant.Type, grant.Subject, grant.Level); err != nil {
				return err
			}
		}
		return audit(ctx, tx, user, "file_permissions", id)
	})
	if err != nil {
		s.recordFileFailure(req, user, id, "file_permissions", err)
		respondFileError(w, err, "save file policy")
		return
	}
	reply(w, http.StatusOK, map[string]bool{"ok": true})
}
