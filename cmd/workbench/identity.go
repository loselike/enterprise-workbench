package main

import (
	"context"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"os"
	"regexp"
	"strings"
	"unicode"
	"unicode/utf8"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"
	"github.com/jackc/pgx/v5/pgxpool"

	"workbench.local/workbench/internal/admin/store"
	"workbench.local/workbench/internal/identity"
)

var rtxID = regexp.MustCompile(`^[1-9][0-9]{0,31}$`)

type registrationDraft struct {
	Format      string
	Source      string
	Departments []struct {
		SourceDepartmentID, SourceParentID, Name string
	}
	Accounts []struct {
		SourceUserID, SourceLogin, DisplayName, ProposedDepartmentID, JobTitle, Status string
	}
}

func identityCommand(ctx context.Context, db *pgxpool.Pool, args []string, passwordInput io.Reader) error {
	if len(args) == 0 {
		return errors.New("usage: workbench identity {import|import-groups|register-disabled|department|provision|reset}")
	}
	f := flag.NewFlagSet(args[0], flag.ContinueOnError)
	switch args[0] {
	case "import":
		file := f.String("file", "", "registration draft JSON")
		if err := f.Parse(args[1:]); err != nil || f.NArg() != 0 || *file == "" {
			return errors.New("usage: workbench identity import --file <registration-draft>")
		}
		return importRegistration(ctx, db, *file)
	case "import-groups":
		file := f.String("file", "", "RTX group registration draft JSON")
		if err := f.Parse(args[1:]); err != nil || f.NArg() != 0 || *file == "" {
			return errors.New("usage: workbench identity import-groups --file <group-draft>")
		}
		return importRTXGroups(ctx, db, *file)
	case "register-disabled":
		file := f.String("file", "", "registration draft JSON selecting existing RTX records")
		if err := f.Parse(args[1:]); err != nil || f.NArg() != 0 || *file == "" {
			return errors.New("usage: workbench identity register-disabled --file <registration-draft>")
		}
		return registerDisabledRTX(ctx, db, *file)
	case "department":
		name := f.String("name", "", "verified department name")
		parent := f.String("parent", "", "existing parent department name")
		if err := f.Parse(args[1:]); err != nil || f.NArg() != 0 || !validDepartment(*name) ||
			(*parent != "" && (!validDepartment(*parent) || *parent == *name)) {
			return errors.New("usage: workbench identity department --name <name> [--parent <name>]")
		}
		if err := store.New(db).SaveOrganizationUnit(ctx, store.SaveOrganizationUnitParams{
			ID: *name, Name: *name, ParentID: nullableText(*parent),
		}); err != nil {
			return errors.New("could not register department; check existing parent")
		}
		return nil
	case "provision":
		id := f.String("source-id", "", "verified RTX numeric user ID")
		name := f.String("name", "", "verified display name")
		department := f.String("department", "", "verified department name")
		username := f.String("username", "", "workbench username (defaults to RTX username)")
		admin := f.Bool("system-admin", false, "explicitly grant system administration in the department")
		audit := f.Bool("audit-reader", false, "explicitly grant audit access in the department")
		if err := f.Parse(args[1:]); err != nil || f.NArg() != 0 || !rtxID.MatchString(*id) || !validPersonText(*name, 100) || *name == "工作台" || !validDepartment(*department) {
			return errors.New("usage: workbench identity provision --source-id <id> --name <verified-name> --department <verified-department> [--username <username>]")
		}
		password, err := readTemporaryPassword(passwordInput)
		if err != nil {
			return err
		}
		return provisionRegistration(ctx, db, *id, *username, store.CreateFormalDirectoryPersonParams{
			Code: "RTX-" + *id, Name: *name, Department: *department, SystemAdmin: *admin, AuditReader: *audit,
		}, password)
	case "reset":
		id := f.String("source-id", "", "verified RTX numeric user ID")
		if err := f.Parse(args[1:]); err != nil || f.NArg() != 0 || !rtxID.MatchString(*id) {
			return errors.New("usage: workbench identity reset --source-id <id>")
		}
		password, err := readTemporaryPassword(passwordInput)
		if err != nil {
			return err
		}
		return resetRegistration(ctx, db, *id, password)
	default:
		return errors.New("usage: workbench identity {import|import-groups|register-disabled|department|provision|reset}")
	}
}

func readRegistrationDraft(path string) (registrationDraft, error) {
	var draft registrationDraft
	f, err := os.Open(path)
	if err != nil {
		return draft, errors.New("could not open registration draft")
	}
	defer f.Close()
	const maxDraft = 2 << 20
	raw, err := io.ReadAll(io.LimitReader(f, maxDraft+1))
	if err != nil || len(raw) > maxDraft || json.Unmarshal(raw, &draft) != nil ||
		draft.Format != "workbench-rtx-registration-draft/v1" || draft.Source != "Tencent RTX" || len(draft.Accounts) == 0 {
		return draft, errors.New("invalid RTX registration draft")
	}
	return draft, nil
}

func importRegistration(ctx context.Context, db *pgxpool.Pool, path string) error {
	draft, err := readRegistrationDraft(path)
	if err != nil {
		return err
	}
	departmentIDs := make(map[string]string)
	parentIDs := make(map[string]string)
	names := make(map[string]bool)
	for _, unit := range draft.Departments {
		if !rtxID.MatchString(unit.SourceDepartmentID) || !validDepartment(unit.Name) || departmentIDs[unit.SourceDepartmentID] != "" ||
			names[unit.Name] || (unit.SourceParentID != "0" && !rtxID.MatchString(unit.SourceParentID)) {
			return errors.New("invalid or duplicate RTX department")
		}
		departmentIDs[unit.SourceDepartmentID] = unit.Name
		parentIDs[unit.SourceDepartmentID] = unit.SourceParentID
		names[unit.Name] = true
	}
	for _, unit := range draft.Departments {
		visited := make(map[string]bool)
		for id := unit.SourceDepartmentID; id != "0"; id = parentIDs[id] {
			if visited[id] || departmentIDs[id] == "" {
				return errors.New("inconsistent RTX department hierarchy")
			}
			visited[id] = true
		}
	}
	seen := make(map[string]bool)
	for _, person := range draft.Accounts {
		if !rtxID.MatchString(person.SourceUserID) || !validPersonText(person.SourceLogin, 128) || seen[person.SourceUserID] ||
			person.Status != "pending_registration" ||
			(person.DisplayName != "" && !validPersonText(person.DisplayName, 100)) ||
			(person.JobTitle != "" && !validPersonText(person.JobTitle, 100)) ||
			(person.ProposedDepartmentID != "" && departmentIDs[person.ProposedDepartmentID] == "") {
			return errors.New("invalid or duplicate RTX registration entry")
		}
		seen[person.SourceUserID] = true
	}
	err = pgx.BeginFunc(ctx, db, func(tx pgx.Tx) error {
		q := store.New(tx)
		saved := map[string]bool{"0": true}
		var saveDepartment func(string) error
		saveDepartment = func(id string) error {
			if saved[id] {
				return nil
			}
			parent := parentIDs[id]
			if err := saveDepartment(parent); err != nil {
				return err
			}
			name := departmentIDs[id]
			err := q.SaveOrganizationUnit(ctx, store.SaveOrganizationUnitParams{ID: name, Name: name, ParentID: nullableText(departmentIDs[parent])})
			saved[id] = err == nil
			return err
		}
		for _, unit := range draft.Departments {
			if err := saveDepartment(unit.SourceDepartmentID); err != nil {
				return err
			}
		}
		for _, person := range draft.Accounts {
			if err := q.InsertRegistration(ctx, store.InsertRegistrationParams{
				SourceID: person.SourceUserID, SourceLogin: person.SourceLogin, DisplayName: nullableText(person.DisplayName),
				ProposedDepartment: nullableText(departmentIDs[person.ProposedDepartmentID]), JobTitle: nullableText(person.JobTitle),
			}); err != nil {
				return err
			}
		}
		return nil
	})
	if err != nil {
		return errors.New("could not commit RTX registration draft")
	}
	fmt.Printf("Processed %d registration entries across %d source departments. Existing provisioned accounts are preserved.\n", len(draft.Accounts), len(draft.Departments))
	return nil
}

func provisionRegistration(ctx context.Context, db *pgxpool.Pool, id, username string, person store.CreateFormalDirectoryPersonParams, password identity.Password) error {
	return updateRegistration(ctx, db, id, func(tx pgx.Tx, q *store.Queries, candidate store.RegistrationForUpdateRow) error {
		if candidate.ProvisionedCode.Valid {
			return errors.New("account already provisioned; use reset for credential rotation")
		}
		if username == "" {
			username = candidate.SourceLogin
		}
		username = identity.Username(username)
		if username == "" {
			return errors.New("specify a valid unique --username")
		}
		person.Job = candidate.JobTitle.String
		if err := q.CreateFormalDirectoryPerson(ctx, person); err != nil {
			return errors.New("could not create directory account; check verified department and display name uniqueness")
		}
		if err := q.SavePassword(ctx, store.SavePasswordParams{
			AccountCode: person.Code, Username: username, Salt: password.Salt, Digest: password.Digest,
		}); err != nil {
			return errors.New("could not create credentials; check username uniqueness")
		}
		if err := q.BindRegistration(ctx, store.BindRegistrationParams{SourceID: id, Code: nullableText(person.Code)}); err != nil {
			return errors.New("could not bind registration")
		}
		return recordRegistrationAction(ctx, tx, person.Code, "admin_account_provisioned")
	})
}

func resetRegistration(ctx context.Context, db *pgxpool.Pool, id string, password identity.Password) error {
	return updateRegistration(ctx, db, id, func(tx pgx.Tx, q *store.Queries, candidate store.RegistrationForUpdateRow) error {
		if !candidate.ProvisionedCode.Valid {
			return errors.New("account has not been provisioned")
		}
		code := candidate.ProvisionedCode.String
		count, err := q.ResetPassword(ctx, store.ResetPasswordParams{AccountCode: code, Salt: password.Salt, Digest: password.Digest})
		if err != nil || count != 1 {
			return errors.New("could not reset password")
		}
		if err := q.RevokeAccountSessions(ctx, code); err != nil {
			return errors.New("could not revoke account sessions")
		}
		return recordRegistrationAction(ctx, tx, code, "admin_password_reset")
	})
}

func updateRegistration(ctx context.Context, db *pgxpool.Pool, id string, update func(pgx.Tx, *store.Queries, store.RegistrationForUpdateRow) error) error {
	tx, err := db.Begin(ctx)
	if err != nil {
		return errors.New("could not connect to registration database")
	}
	defer tx.Rollback(ctx)
	q := store.New(tx)
	candidate, err := q.RegistrationForUpdate(ctx, id)
	if err != nil {
		return errors.New("could not find registration")
	}
	if err := update(tx, q, candidate); err != nil {
		return err
	}
	if err := tx.Commit(ctx); err != nil {
		return errors.New("could not commit registration change")
	}
	return nil
}

func recordRegistrationAction(ctx context.Context, tx pgx.Tx, code, action string) error {
	_, err := tx.Exec(ctx, `INSERT INTO pilot_audit (department, actor, action, target)
		SELECT department, '账号登记工具 / ' || session_user, $2, code FROM pilot_directory_person WHERE code=$1`, code, action)
	if err != nil {
		return errors.New("could not record registration audit event")
	}
	return nil
}

func readTemporaryPassword(input io.Reader) (identity.Password, error) {
	// Require one line from the operator's private password delivery channel.
	raw, err := io.ReadAll(io.LimitReader(input, 515))
	if err != nil || len(raw) > 514 {
		return identity.Password{}, errors.New("could not read temporary password")
	}
	value := strings.TrimSuffix(strings.TrimSuffix(string(raw), "\n"), "\r")
	if strings.ContainsAny(value, "\r\n\x00") {
		return identity.Password{}, errors.New("expected one line of password input")
	}
	return identity.HashPassword(value)
}

func nullableText(value string) pgtype.Text {
	return pgtype.Text{String: value, Valid: value != ""}
}

func validDepartment(value string) bool {
	return validPersonText(value, 100) && !strings.ContainsAny(value, ":/\\") &&
		!strings.EqualFold(value, "team-a") && !strings.EqualFold(value, "team-b")
}

func validPersonText(value string, maxLength int) bool {
	return value != "" && strings.TrimSpace(value) == value && utf8.ValidString(value) &&
		utf8.RuneCountInString(value) <= maxLength && strings.IndexFunc(value, unicode.IsControl) == -1
}
