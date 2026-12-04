package pilot

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"

	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5"

	"workbench.local/workbench/internal/authorization"
	"workbench.local/workbench/internal/cases"
)

func canManageRule(actor directoryPerson, rule communicationRule) bool {
	return actor.systemAdmin || (actor.Admin && rule.Kind != "specified" && rule.Scope == actor.Department)
}

func canonicalRule(rule communicationRule) communicationRule {
	if rule.Kind == "specified" && rule.From > rule.To {
		rule.From, rule.To = rule.To, rule.From
		rule.Mask = reverseMask(rule.Mask)
	}
	return rule
}

func readRule(ctx context.Context, tx pgx.Tx, key communicationRule) (*communicationRule, error) {
	row := key
	err := tx.QueryRow(ctx, `SELECT enabled,mask FROM pilot_communication_rule
	    WHERE kind=$1 AND scope_department=$2 AND from_department=$3 AND to_department=$4`,
		key.Kind, key.Scope, key.From, key.To).Scan(&row.Enabled, &row.Mask)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, nil
	}
	return &row, err
}

func recordRuleChange(ctx context.Context, tx pgx.Tx, user cases.Identity, action string, key communicationRule, before, after *communicationRule) error {
	payload, err := json.Marshal(struct {
		Scope  string             `json:"scope"`
		From   string             `json:"from"`
		To     string             `json:"to"`
		Before *communicationRule `json:"before"`
		After  *communicationRule `json:"after"`
	}{key.Scope, key.From, key.To, before, after})
	if err != nil {
		return err
	}
	_, err = tx.Exec(ctx, `INSERT INTO pilot_audit (department,actor,action,target,source_ip,communication_rule_change)
	    VALUES ($1,$2,$3,$4,NULLIF($5::text,'')::inet,$6::jsonb)`,
		user.Department, user.Name, action, key.Kind, sourceIP(ctx), payload)
	return err
}

func (s service) saveCommunicationRule(w http.ResponseWriter, req *http.Request, user cases.Identity) {
	var rule communicationRule
	if !readJSON(w, req, &rule) {
		return
	}
	rule.Kind = chi.URLParam(req, "kind")
	rule = canonicalRule(rule)
	if !validRule(rule) || (rule.Kind == "specified" && rule.Scope != "") {
		failure(w, http.StatusBadRequest, "规则范围或权限设置无效")
		return
	}
	s.changeCommunication(w, req, user, authorization.ManageCommunication, func(ctx context.Context, tx pgx.Tx, actor directoryPerson) error {
		if !canManageRule(actor, rule) {
			return errCommunicationForbidden
		}
		if rule.Scope != "" || rule.Kind == "specified" {
			departments, err := communicationDepartments(ctx, tx)
			if err != nil {
				return err
			}
			valid := 0
			for _, department := range departments {
				if department.ID == rule.From || department.ID == rule.To || department.ID == rule.Scope {
					valid++
				}
			}
			if (rule.Kind == "specified" && valid != 2) || (rule.Scope != "" && valid != 1) {
				return errInvalidRuleDepartments
			}
		}
		before, err := readRule(ctx, tx, rule)
		if err != nil {
			return err
		}
		if before != nil && req.URL.Query().Get("create") == "1" {
			return errRuleExists
		}
		_, err = tx.Exec(ctx, `INSERT INTO pilot_communication_rule (kind,enabled,mask,from_department,to_department,scope_department)
		    VALUES ($1,$2,$3,$4,$5,$6)
		    ON CONFLICT (kind,scope_department,from_department,to_department) DO UPDATE SET enabled=EXCLUDED.enabled,mask=EXCLUDED.mask`,
			rule.Kind, rule.Enabled, rule.Mask, rule.From, rule.To, rule.Scope)
		if err != nil {
			return err
		}
		return recordRuleChange(ctx, tx, user, "communication_rule_save", rule, before, &rule)
	})
}

func (s service) deleteCommunicationRule(w http.ResponseWriter, req *http.Request, user cases.Identity) {
	query := req.URL.Query()
	key := canonicalRule(communicationRule{Kind: chi.URLParam(req, "kind"), Scope: query.Get("scope"),
		From: query.Get("from"), To: query.Get("to")})
	if (!validRule(key) && !(key.Kind == "specified" && key.From == "" && key.To == "")) || (key.Kind == "specified" && key.Scope != "") {
		failure(w, http.StatusBadRequest, "规则范围无效")
		return
	}
	s.changeCommunication(w, req, user, authorization.ManageCommunication, func(ctx context.Context, tx pgx.Tx, actor directoryPerson) error {
		if !canManageRule(actor, key) {
			return errCommunicationForbidden
		}
		if key.Kind == "specified" && key.From == "" {
			rows, err := tx.Query(ctx, "SELECT from_department,to_department FROM pilot_communication_rule WHERE kind='specified' LIMIT 2")
			if err != nil {
				return err
			}
			pair, err := pgx.CollectExactlyOneRow(rows, pgx.RowToStructByPos[struct{ From, To string }])
			if errors.Is(err, pgx.ErrTooManyRows) {
				return errMissingRuleKey
			}
			if errors.Is(err, pgx.ErrNoRows) {
				return nil
			}
			if err != nil {
				return err
			}
			key.From, key.To = pair.From, pair.To
		}
		before, err := readRule(ctx, tx, key)
		if err != nil || before == nil {
			return err
		}
		_, err = tx.Exec(ctx, `DELETE FROM pilot_communication_rule
		    WHERE kind=$1 AND scope_department=$2 AND from_department=$3 AND to_department=$4`, key.Kind, key.Scope, key.From, key.To)
		if err != nil {
			return err
		}
		return recordRuleChange(ctx, tx, user, "communication_rule_delete", key, before, nil)
	})
}
