package pilot

import (
	"net/http"
	"strings"

	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"

	"workbench.local/workbench/internal/cases"
)

const handoverFileCondition = `
    f.department=$1 AND f.space='department'
    AND (f.deleted_at IS NULL OR f.trash_root=f.id)
    AND (pilot_file_owner_name(f.owner_code,f.uploaded_by)=$2 OR ($3 AND NOT EXISTS (
        SELECT 1 FROM pilot_directory_person p
        WHERE p.name=pilot_file_owner_name(f.owner_code,f.uploaded_by) AND p.department=$1 AND p.account_enabled
    )))`

func (s service) fileOwnership(w http.ResponseWriter, req *http.Request, user cases.Identity) {
	offset, ok := assignmentPage(w, req, adminPageSize)
	if !ok {
		return
	}
	keyword := strings.TrimSpace(req.URL.Query().Get("q"))
	if len(keyword) > 160 {
		failure(w, http.StatusBadRequest, "请缩短搜索条件")
		return
	}
	ctx := req.Context()
	type entry struct {
		ID      string `json:"id"`
		Name    string `json:"name"`
		Kind    string `json:"kind"`
		Owner   string `json:"owner"`
		Deleted bool   `json:"deleted"`
	}
	rows, err := s.db.Query(ctx, `SELECT f.id::text,f.name,f.kind,pilot_file_owner_name(f.owner_code,f.uploaded_by),f.deleted_at IS NOT NULL
	    FROM pilot_file f WHERE `+handoverFileCondition+`
	      AND ($4='' OR strpos(lower(f.name),lower($4))>0)
	    ORDER BY lower(f.name),f.id LIMIT 13 OFFSET $5`, user.Department, user.Name, accountAccess(ctx).SystemAdmin, keyword, offset)
	if err != nil {
		unavailable(w, "list department handover entries")
		return
	}
	items, err := pgx.CollectRows(rows, pgx.RowToStructByPos[entry])
	if err != nil {
		unavailable(w, "read department handover entries")
		return
	}
	type recipient struct {
		Code string `json:"code"`
		Name string `json:"name"`
	}
	rows, err = s.db.Query(ctx, `SELECT p.code,p.name FROM pilot_directory_person p
	    WHERE p.department=$1 AND p.account_enabled AND
	      (EXISTS (SELECT 1 FROM workbench_password w WHERE w.account_code=p.code))=$2 ORDER BY p.name,p.code`,
		user.Department, formalIdentity(ctx))
	if err != nil {
		unavailable(w, "list recipients")
		return
	}
	people, err := pgx.CollectRows(rows, pgx.RowToStructByPos[recipient])
	if err != nil {
		unavailable(w, "read recipients")
		return
	}
	reply(w, http.StatusOK, map[string]any{"items": items[:min(len(items), adminPageSize)], "hasNext": len(items) > adminPageSize, "people": people})
}

func (s service) transferFileOwnership(w http.ResponseWriter, req *http.Request, user cases.Identity) {
	var input struct {
		Recipient string `json:"recipient"`
		Owner     string `json:"owner"`
	}
	if !readJSON(w, req, &input) {
		return
	}
	var id pgtype.UUID
	if id.Scan(chi.URLParam(req, "id")) != nil || !id.Valid || input.Recipient == "" || input.Owner == "" {
		failure(w, http.StatusBadRequest, "请选择文件和接收人")
		return
	}
	ctx := req.Context()
	err := pgx.BeginFunc(ctx, s.db, func(tx pgx.Tx) error {
		if _, err := tx.Exec(ctx, "SELECT pg_advisory_xact_lock($1)", storageLock); err != nil {
			return err
		}
		actor, err := loadBusinessAccess(ctx, tx, true)
		if err != nil {
			return err
		}
		if !actor.enabled || actor.department != user.Department {
			return errFileScope
		}
		var owner, recipient string
		if err := tx.QueryRow(ctx, `SELECT pilot_file_owner_name(f.owner_code,f.uploaded_by)
		    FROM pilot_file f WHERE `+handoverFileCondition+" AND f.id=$4 FOR UPDATE",
			user.Department, user.Name, actor.systemAdmin, id).Scan(&owner); err != nil {
			return err
		}
		if owner != input.Owner {
			return errPolicyChanged
		}
		if err := tx.QueryRow(ctx, `SELECT p.name FROM pilot_directory_person p
		    WHERE p.code=$1 AND p.department=$2 AND p.account_enabled
		      AND (EXISTS (SELECT 1 FROM workbench_password w WHERE w.account_code=p.code))=$3 FOR SHARE`,
			input.Recipient, user.Department, formalIdentity(ctx)).Scan(&recipient); err != nil {
			return err
		}
		if owner == recipient {
			return errFileScope
		}
		rows, err := tx.Query(ctx, `WITH RECURSIVE inherited(id) AS (
		    SELECT $1::uuid UNION ALL SELECT f.id FROM pilot_file f JOIN inherited i ON f.parent_id=i.id
		    WHERE f.department=$2 AND f.space='department'
		), changes AS (
		    UPDATE pilot_file f SET owner_code=$3,access_revision=gen_random_uuid()
		    FROM inherited i WHERE f.id=i.id AND pilot_file_owner_name(f.owner_code,f.uploaded_by)=$4
		    RETURNING f.id
		)
		INSERT INTO pilot_audit (department,actor,action,target,source_ip,file_owner_change)
		    SELECT $2,$5,'file_ownership_changed',id::text,NULLIF($6::text,'')::inet,
		        jsonb_build_object('before',$4::text,'after',$7::text,'recipient',$3::text) FROM changes RETURNING target`,
			id, user.Department, input.Recipient, owner, user.Name, sourceIP(ctx), recipient)
		if err != nil {
			return err
		}
		affected, err := pgx.CollectRows(rows, pgx.RowTo[string])
		if err != nil {
			return err
		}
		var inaccessible bool
		if err := tx.QueryRow(ctx, `SELECT EXISTS (
		    SELECT 1 FROM unnest($1::text[]) changed(id)
		    CROSS JOIN LATERAL pilot_file_access(changed.id::uuid,$2,$3) access
		    WHERE access.level<>'edit')`, affected, user.Department, recipient).Scan(&inaccessible); err != nil {
			return err
		}
		if inaccessible {
			return errFileScope
		}
		return nil
	})
	if err != nil {
		respondFileError(w, err, "transfer file ownership")
		return
	}
	reply(w, http.StatusOK, map[string]bool{"ok": true})
}
