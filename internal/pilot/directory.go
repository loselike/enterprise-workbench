package pilot

import (
	"context"
	"errors"
	"net/http"
	"slices"
	"strings"

	"github.com/jackc/pgx/v5"

	"workbench.local/workbench/internal/authorization"
	"workbench.local/workbench/internal/cases"
	"workbench.local/workbench/internal/identity"
)

const (
	canStart   = 1
	canReply   = 2
	directBoth = 15
	policyLock = 18149001
)

type directoryPerson struct {
	Code        string `json:"code"`
	Name        string `json:"name"`
	Department  string `json:"department"`
	Job         string `json:"job"`
	Extension   string `json:"extension"`
	Supervisor  bool   `json:"supervisor"`
	Admin       bool   `json:"admin"`
	Online      bool   `json:"online"`
	systemAdmin bool
	chatAccess  chatAccess
}

type communicationRule struct {
	Kind    string `json:"kind"`
	Enabled bool   `json:"enabled"`
	Mask    int    `json:"mask"`
	From    string `json:"from"`
	To      string `json:"to"`
	Scope   string `json:"scope"`
}

type communicationDepartment struct {
	ID   string `json:"id"`
	Name string `json:"name"`
}

func communicationDepartments(ctx context.Context, db policyReader) ([]communicationDepartment, error) {
	rows, err := db.Query(ctx, `SELECT id, name FROM workbench_department
	    WHERE ($1::boolean AND id NOT IN ('team-a','team-b',$2))
	       OR (NOT $1::boolean AND id IN ('team-a','team-b'))
	    ORDER BY name, id`, formalIdentity(ctx), identity.UnassignedDepartment)
	if err != nil {
		return nil, err
	}
	return pgx.CollectRows(rows, pgx.RowToStructByPos[communicationDepartment])
}

type personPolicy struct {
	First  string
	Second string
	Mask   int
}

type policyReader interface {
	Query(context.Context, string, ...any) (pgx.Rows, error)
}

type policySet struct {
	people    []directoryPerson
	rules     []communicationRule
	overrides []personPolicy
}

func loadPolicies(ctx context.Context, db policyReader) (policySet, error) {
	var result policySet
	rows, err := db.Query(ctx, `SELECT code,name,department,job,extension,supervisor,communication_admin,system_admin,
	    COALESCE(last_seen > now() - interval '90 seconds', false),chat_preview,chat_download,chat_watermark,chat_create_group
	    FROM pilot_directory_person p
	    WHERE (EXISTS (SELECT 1 FROM workbench_password w WHERE w.account_code = p.code)) = $1
	        AND p.account_enabled
	    ORDER BY code`, formalIdentity(ctx))
	if err != nil {
		return result, err
	}
	result.people, err = pgx.CollectRows(rows, func(row pgx.CollectableRow) (directoryPerson, error) {
		var p directoryPerson
		err := row.Scan(&p.Code, &p.Name, &p.Department, &p.Job, &p.Extension, &p.Supervisor, &p.Admin, &p.systemAdmin, &p.Online,
			&p.chatAccess.Preview, &p.chatAccess.Download, &p.chatAccess.Watermark, &p.chatAccess.CreateGroup)
		return p, err
	})
	if err != nil {
		return result, err
	}
	rows, err = db.Query(ctx, "SELECT kind, enabled, mask, from_department, to_department, scope_department FROM pilot_communication_rule ORDER BY kind, scope_department, from_department, to_department")
	if err != nil {
		return result, err
	}
	result.rules, err = pgx.CollectRows(rows, pgx.RowToStructByPos[communicationRule])
	if err != nil {
		return result, err
	}
	rows, err = db.Query(ctx, "SELECT first_code, second_code, mask FROM pilot_person_communication")
	if err != nil {
		return result, err
	}
	result.overrides, err = pgx.CollectRows(rows, pgx.RowToStructByPos[personPolicy])
	return result, err
}

func (p policySet) byName(name string) (directoryPerson, bool) {
	i := slices.IndexFunc(p.people, func(person directoryPerson) bool { return person.Name == name })
	if i < 0 {
		return directoryPerson{}, false
	}
	return p.people[i], true
}

func (p policySet) byCode(code string) (directoryPerson, bool) {
	i := slices.IndexFunc(p.people, func(person directoryPerson) bool { return person.Code == code })
	if i < 0 {
		return directoryPerson{}, false
	}
	return p.people[i], true
}

func reverseMask(mask int) int { return (mask&3)<<2 | (mask >> 2) }

func (p policySet) pairOverride(from, to string) (int, bool) {
	for _, override := range p.overrides {
		if override.First == from && override.Second == to {
			return override.Mask, true
		}
		if override.First == to && override.Second == from {
			return reverseMask(override.Mask), true
		}
	}
	return 0, false
}

func (p policySet) effective(from, to directoryPerson) (int, string) {
	if from.Code == to.Code {
		return 0, "本人"
	}
	person, overridden := p.pairOverride(from.Code, to.Code)
	facts := authorization.DirectRules{SystemAdmin: from.systemAdmin || to.systemAdmin, Person: overridden}
	var specified, supervisor, department int
	var localSupervisor, localDepartment bool
	same := from.Department == to.Department
	localRules := map[string]communicationRule{}
	if same {
		for _, rule := range p.rules {
			if rule.Scope == from.Department && rule.Scope != "" {
				localRules[rule.Kind] = rule
			}
		}
	}
	for _, rule := range p.rules {
		if rule.Scope != "" && (!same || rule.Scope != from.Department) {
			continue
		}
		if _, exists := localRules[rule.Kind]; exists && rule.Scope == "" {
			continue
		}
		if !rule.Enabled {
			continue
		}
		switch rule.Kind {
		case "specified":
			if rule.From == from.Department && rule.To == to.Department {
				facts.Specified, specified = true, rule.Mask
			} else if rule.From == to.Department && rule.To == from.Department {
				facts.Specified, specified = true, reverseMask(rule.Mask)
			}
		case "lead":
			if same && from.Supervisor != to.Supervisor {
				supervisor = rule.Mask
				if !from.Supervisor {
					supervisor = reverseMask(supervisor)
				}
				facts.Supervisor, localSupervisor = true, rule.Scope != ""
			}
		case "same":
			if same {
				facts.SameDepartment, department, localDepartment = true, rule.Mask, rule.Scope != ""
			}
		}
	}
	switch facts.Rule() {
	case authorization.SystemAdminRule:
		return directBoth, "系统管理员"
	case authorization.PersonRule:
		return person, "人员设置"
	case authorization.SpecifiedRule:
		return specified, "指定部门通信"
	case authorization.SupervisorRule:
		if localSupervisor {
			return supervisor, "本部门上级规则"
		}
		return supervisor, "上级单向通知"
	case authorization.DepartmentRule:
		if localDepartment {
			return department, "本部门成员规则"
		}
		return department, "部门双向通信"
	case authorization.DefaultDirectRule:
		return directBoth, "默认双向"
	default:
		return 0, "规则不可用"
	}
}

func (s service) directory(w http.ResponseWriter, req *http.Request, user cases.Identity) {
	policies, err := loadPolicies(req.Context(), s.db)
	if err != nil {
		unavailable(w, "list directory")
		return
	}
	me, ok := policies.byName(user.Name)
	if !ok {
		failure(w, http.StatusForbidden, "目录账户未登记")
		return
	}
	type member struct {
		directoryPerson
		Mask            int         `json:"mask"`
		PolicyProtected bool        `json:"policyProtected"`
		PolicySource    string      `json:"policySource"`
		ChatKey         string      `json:"chatKey"`
		ChatAccess      *chatAccess `json:"chatAccess,omitempty"`
	}
	facts := accountPolicy(accountAccess(req.Context()))
	facts.Department, facts.CommunicationAdmin = me.Department, me.Admin
	canManage := facts.Allows(authorization.ManageCommunication)
	var departments []communicationDepartment
	if canManage {
		departments, err = communicationDepartments(req.Context(), s.db)
		if err != nil {
			unavailable(w, "list communication departments")
			return
		}
	}
	list := make([]member, 0, len(policies.people))
	for _, person := range policies.people {
		mask, source := policies.effective(me, person)
		entry := member{directoryPerson: person, Mask: mask, PolicySource: source, PolicyProtected: me.Code != person.Code && (me.systemAdmin || person.systemAdmin)}
		facts.SameAccount, facts.TargetDepartment = me.Code == person.Code, person.Department
		if facts.Allows(authorization.InspectChatAccess) {
			entry.ChatAccess = &person.chatAccess
		}
		if me.Code != person.Code {
			entry.ChatKey = directThread(me, person).Key
		}
		list = append(list, entry)
	}
	visibleRules := make([]communicationRule, 0, len(policies.rules))
	for _, rule := range policies.rules {
		if me.systemAdmin || (rule.Scope == "" && (rule.Kind != "specified" || rule.From == me.Department || rule.To == me.Department)) || rule.Scope == me.Department {
			visibleRules = append(visibleRules, rule)
		}
	}
	reply(w, http.StatusOK, map[string]any{"self": me.Code, "department": me.Department, "canManageGlobalRules": me.systemAdmin, "canManage": canManage, "canManagePairs": facts.Allows(authorization.ManageCommunicationPairs), "canManageChatAccess": facts.Allows(authorization.ManageChatAccess), "people": list, "rules": visibleRules, "departments": departments})
}

func (s service) presence(w http.ResponseWriter, req *http.Request, user cases.Identity) {
	_, err := s.db.Exec(req.Context(), "UPDATE pilot_directory_person SET last_seen = now() WHERE name = $1", user.Name)
	if err != nil {
		unavailable(w, "update presence")
		return
	}
	reply(w, http.StatusOK, map[string]bool{"ok": true})
}

var errCommunicationForbidden = errors.New("communication forbidden")
var errRuleExists = errors.New("communication rule already exists")
var errMissingRuleKey = errors.New("select communication rule to delete")
var errProtectedPair = errors.New("protected communication pair")
var errInvalidDirectoryTarget = errors.New("invalid directory target")
var errInvalidRuleDepartments = errors.New("invalid communication rule departments")

func (s service) changeCommunication(w http.ResponseWriter, req *http.Request, user cases.Identity, permission authorization.AccountAction, operation func(context.Context, pgx.Tx, directoryPerson) error) {
	ctx := req.Context()
	err := pgx.BeginFunc(ctx, s.db, func(tx pgx.Tx) error {
		if _, err := tx.Exec(ctx, "SELECT pg_advisory_xact_lock($1)", policyLock); err != nil {
			return err
		}
		var actor directoryPerson
		if err := tx.QueryRow(ctx, "SELECT code, department, communication_admin, system_admin FROM pilot_directory_person WHERE name=$1 AND account_enabled FOR SHARE", user.Name).Scan(&actor.Code, &actor.Department, &actor.Admin, &actor.systemAdmin); err != nil {
			return err
		}
		if !(authorization.Account{Enabled: true, SystemAdmin: actor.systemAdmin, CommunicationAdmin: actor.Admin}).Allows(permission) {
			return errCommunicationForbidden
		}
		return operation(ctx, tx, actor)
	})
	switch {
	case errors.Is(err, errCommunicationForbidden), errors.Is(err, pgx.ErrNoRows):
		failure(w, http.StatusForbidden, "需要通信管理权限")
	case errors.Is(err, errProtectedPair):
		failure(w, http.StatusForbidden, "系统管理员始终可与启用员工双向通信")
	case errors.Is(err, errInvalidDirectoryTarget):
		failure(w, http.StatusBadRequest, "请选择存在的其他员工")
	case errors.Is(err, errRuleExists):
		failure(w, http.StatusConflict, "该范围已有规则，请编辑现有规则")
	case errors.Is(err, errMissingRuleKey):
		failure(w, http.StatusBadRequest, "请选择要删除的部门间规则")
	case errors.Is(err, errInvalidRuleDepartments):
		failure(w, http.StatusBadRequest, "请选择两个不同的有效部门")
	case err != nil:
		unavailable(w, "save communication policy")
	default:
		reply(w, http.StatusOK, map[string]bool{"ok": true})
	}
}

func (s service) setPersonCommunication(w http.ResponseWriter, req *http.Request, user cases.Identity) {
	var input struct {
		Targets []string `json:"targets"`
		Mask    *int     `json:"mask"`
		Inherit bool     `json:"inherit"`
	}
	if !readJSON(w, req, &input) {
		return
	}
	if len(input.Targets) == 0 || len(input.Targets) > 50 || !validPairSetting(input.Mask, input.Inherit) {
		failure(w, http.StatusBadRequest, "请选择员工和有效的权限设置")
		return
	}
	s.changeCommunication(w, req, user, authorization.ManageCommunication, func(ctx context.Context, tx pgx.Tx, actor directoryPerson) error {
		for _, target := range input.Targets {
			if err := savePairPolicy(ctx, tx, actor.Code, target, input.Mask, actor.Department); err != nil {
				return err
			}
		}
		return audit(ctx, tx, user, "communication_person_policy", strings.Join(input.Targets, ","))
	})
}

func validRule(rule communicationRule) bool {
	if rule.Mask < 0 || rule.Mask > 15 {
		return false
	}
	switch rule.Kind {
	case "same":
		return rule.From == "" && rule.To == "" && (rule.Mask&3) == (rule.Mask>>2)
	case "lead":
		return rule.From == "" && rule.To == ""
	case "specified":
		return rule.From != "" && rule.To != "" && rule.From != rule.To
	default:
		return false
	}
}
