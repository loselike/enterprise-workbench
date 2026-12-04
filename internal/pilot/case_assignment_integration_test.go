package pilot

import (
	"context"
	"errors"
	"os"
	"testing"

	"github.com/jackc/pgx/v5/pgxpool"

	adminstore "workbench.local/workbench/internal/admin/store"
	"workbench.local/workbench/internal/cases"
)

func TestFormalCaseAssigneeEligibility(t *testing.T) {
	dsn := os.Getenv("WB_TEST_DATABASE_URL")
	if dsn == "" {
		t.Skip("requires migrated synthetic PostgreSQL database")
	}
	ctx := context.WithValue(context.Background(), formalContextKey{}, true)
	db, err := pgxpool.New(ctx, dsn)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	exec := func(query string, args ...any) {
		t.Helper()
		if _, err := db.Exec(ctx, query, args...); err != nil {
			t.Fatal(err)
		}
	}
	const dept = "case-assignee-test"
	const other = "case-other-dept"
	exec("INSERT INTO workbench_department(id,name) VALUES ($1,$1),($2,$2)", dept, other)
	defer func() {
		exec("DELETE FROM assignment_history WHERE case_id LIKE 'formal-candidate-test-%'")
		exec("DELETE FROM case_assignment_task WHERE scope_key=$1", dept)
		exec("DELETE FROM collection_case WHERE scope_key=$1", dept)
		exec("DELETE FROM import_batch WHERE id='formal-candidate-test-batch'")
		exec("DELETE FROM pilot_audit WHERE department=$1", dept)
		exec("DELETE FROM pilot_directory_person WHERE department IN ($1,$2)", dept, other)
		exec("DELETE FROM workbench_department WHERE id IN ($1,$2)", dept, other)
	}()
	exec(`INSERT INTO pilot_directory_person(code,name,department,job,extension,case_assignee,account_enabled) VALUES
		('assign-valid','可接案',$1,'','',true,true),('assign-disabled','已停用',$1,'','',true,false),
		('assign-ungranted','无授权',$1,'','',false,true),('assign-unprovisioned','待开户',$1,'','',true,true),
		('assign-other','其他部门',$2,'','',true,true)`, dept, other)
	exec(`INSERT INTO workbench_password(account_code,username,salt,digest)
		SELECT code,code,decode(repeat('00',16),'hex'),decode(repeat('00',32),'hex') FROM pilot_directory_person
		WHERE code=ANY(ARRAY['assign-valid','assign-disabled','assign-ungranted','assign-other'])`)
	ctx = context.WithValue(ctx, accountAccessKey{}, adminstore.AccountAccessRow{Code: "assign-valid"})
	exec("UPDATE pilot_directory_person SET business_permissions=ARRAY['caseAssign'] WHERE code='assign-valid'")

	exec("INSERT INTO import_batch(id,source_system,source_batch_code) VALUES ('formal-candidate-test-batch','CCDS','QA')")
	for _, name := range []string{"manual", "batch", "roster"} {
		exec(`INSERT INTO collection_case(id,batch_id,source_system,source_case_id,case_serial,scope_key)
			VALUES ($1,'formal-candidate-test-batch','CCDS',$1,$1,$2)`, "formal-candidate-test-"+name, dept)
	}
	people, err := assignmentPeople(ctx, db, dept, false)
	if err != nil || len(people) != 1 || people[0].Code != "assign-valid" || people[0].Name != "可接案" {
		t.Fatalf("candidates: %+v, %v", people, err)
	}
	user := cases.Identity{Name: "合成分案操作员", Department: dept}
	s := service{db: db}
	for _, mode := range []string{"manual", "batch", "roster"} {
		id := "formal-candidate-test-" + mode
		for _, rejected := range []string{"assign-disabled", "assign-ungranted", "assign-unprovisioned", "assign-other", "DEMO-AGENT-1"} {
			err := s.saveAssignments(ctx, user, id, mode, []assignmentItem{{CaseID: id, Assignee: rejected}})
			if !errors.Is(err, errInvalidAssignee) {
				t.Fatalf("%s accepted %s: %v", mode, rejected, err)
			}
		}
		if err := s.saveAssignments(ctx, user, id, mode, []assignmentItem{{CaseID: id, Assignee: "assign-valid"}}); err != nil {
			t.Fatal(err)
		}
	}

	exec("UPDATE pilot_directory_person SET case_assignee=true WHERE code='assign-ungranted'")
	reassign := []assignmentItem{{CaseID: "formal-candidate-test-manual", Assignee: "assign-ungranted"}}
	if err := s.saveAssignments(ctx, user, "formal-candidate-test-reassign", "manual", reassign); !errors.Is(err, errCasePermission) {
		t.Fatalf("assign without reassign permission: %v", err)
	}
	exec("UPDATE pilot_directory_person SET business_permissions=ARRAY['caseAssign','caseReassign'] WHERE code='assign-valid'")
	if err := s.saveAssignments(ctx, user, "formal-candidate-test-reassign", "manual", reassign); err != nil {
		t.Fatalf("reassign with both permissions: %v", err)
	}
	exec("UPDATE pilot_directory_person SET case_assignee=false WHERE code='assign-valid'")
	if err := s.saveAssignments(ctx, user, "formal-candidate-test-recheck", "manual", []assignmentItem{{CaseID: "formal-candidate-test-manual", Assignee: "assign-valid"}}); !errors.Is(err, errInvalidAssignee) {
		t.Fatalf("revoked candidate: %v", err)
	}
}
