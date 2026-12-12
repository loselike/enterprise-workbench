package pilot

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"testing"
	"testing/fstest"

	"github.com/jackc/pgx/v5/pgxpool"

	"workbench.local/workbench/internal/admin/store"
	"workbench.local/workbench/internal/cases"
)

func TestFormalHomepageAndAdministratorPerformance(t *testing.T) {
	dsn := os.Getenv("WB_TEST_DATABASE_URL")
	if dsn == "" {
		t.Skip("requires migrated synthetic PostgreSQL database")
	}
	ctx := context.Background()
	db, err := pgxpool.New(ctx, dsn)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	const dept = "formal-home-fixture"
	const other = "formal-home-other"
	exec := func(query string, args ...any) {
		t.Helper()
		if _, err := db.Exec(ctx, query, args...); err != nil {
			t.Fatal(err)
		}
	}
	defer func() {
		exec("DELETE FROM performance_settlement_adjustment WHERE settlement_id IN (SELECT id FROM performance_settlement WHERE department=$1)", other)
		exec("DELETE FROM performance_settlement_line WHERE settlement_id IN (SELECT id FROM performance_settlement WHERE department=$1)", other)
		exec("DELETE FROM performance_settlement WHERE department=$1", other)
		exec("DELETE FROM pilot_performance_row WHERE department=$1", other)
		exec("DELETE FROM workbench_performance_snapshot WHERE department=$1", other)
		exec("DELETE FROM collection_case WHERE batch_id='formal-home-fixture'")
		exec("DELETE FROM import_batch WHERE id='formal-home-fixture'")
		exec("DELETE FROM workbench_announcement WHERE publisher_code='home-test-owner'")
		exec("DELETE FROM pilot_audit WHERE department=$1 OR department=$2", dept, other)
		exec("DELETE FROM pilot_login_event WHERE department=$1 OR department=$2", dept, other)
		exec("DELETE FROM pilot_directory_person WHERE department=$1 OR department=$2", dept, other)
		exec("DELETE FROM workbench_department WHERE id=$1 OR id=$2", dept, other)
	}()
	exec("INSERT INTO workbench_department(id,name) VALUES ($1,$1),($2,$2)", dept, other)
	exec(`INSERT INTO pilot_directory_person(code,name,department,job,extension,system_admin)
		VALUES ('home-test-owner','公告测试管理员',$1,'','',true),('home-test-peer','同部门管理员',$1,'','',true),
		       ('home-test-other','外部门员工',$2,'','',false)`, dept, other)
	exec(`INSERT INTO workbench_password(account_code,username,salt,digest,must_change_password)
		SELECT code,code,decode(repeat('00',16),'hex'),decode(repeat('00',32),'hex'),false
		  FROM pilot_directory_person WHERE department=$1 OR department=$2`, dept, other)
	exec("INSERT INTO import_batch(id,source_system,source_batch_code) VALUES ('formal-home-fixture','TEST','formal-home-fixture')")
	exec(`INSERT INTO collection_case(id,batch_id,source_system,source_case_id,case_serial,scope_key,current_assignee)
		SELECT 'home-case-'||i,'formal-home-fixture','TEST','home-case-'||i,'serial-'||i,$1,'home-test-owner'
		FROM generate_series(1,13) t(i)`, dept)
	exec(`INSERT INTO collection_case(id,batch_id,source_system,source_case_id,case_serial,scope_key,current_assignee)
		VALUES ('home-hidden-case','formal-home-fixture','TEST','home-hidden-case','hidden',$1,'home-test-owner')`, other)

	const origin = "https://workbench.test"
	config, err := newFormalAuth(origin, bytes.Repeat([]byte{7}, 32))
	if err != nil {
		t.Fatal(err)
	}
	// The announcement publisher and Tencent import reviewer are intentionally different identities.
	app := newRouter(service{db: db, formal: config, announcementPublisherCode: "home-test-owner", rtxReviewerCode: "home-test-peer", superAdminCode: "home-test-owner"},
		cases.DemoAccess{}, fstest.MapFS{})
	session := func(name, department string) string {
		t.Helper()
		req := httptest.NewRequest(http.MethodPost, origin+"/api/login", nil)
		_, token, _, err := createSession(ctx, req, store.New(db), cases.Identity{Name: name, Department: department}, browserSessionTTL, true)
		if err != nil {
			t.Fatal(err)
		}
		return token
	}
	owner := session("公告测试管理员", dept)
	peer := session("同部门管理员", dept)
	outsider := session("外部门员工", other)
	request := func(method, path, user, body string, status int, digest ...string) *httptest.ResponseRecorder {
		t.Helper()
		req := httptest.NewRequest(method, origin+path, strings.NewReader(body))
		req.Header.Set("Origin", origin)
		if len(digest) > 0 {
			req.Header.Set("X-Import-Preview", digest[0])
		}
		req.AddCookie(&http.Cookie{Name: formalSessionCookie, Value: user})
		response := httptest.NewRecorder()
		app.ServeHTTP(response, req)
		if response.Code != status {
			t.Fatalf("%s %s expected HTTP %d, got %d: %s", method, path, status, response.Code, response.Body.String())
		}
		return response
	}
	tasks := func(user, suffix string, count int, hasNext bool) {
		t.Helper()
		response := request(http.MethodGet, "/api/home/tasks"+suffix, user, "", 200)
		var page struct {
			Items   []caseRow
			HasNext bool
		}
		if err := json.Unmarshal(response.Body.Bytes(), &page); err != nil || len(page.Items) != count || page.HasNext != hasNext {
			t.Fatalf("unexpected personal case tasks: %s (%v)", response.Body.String(), err)
		}
		for _, item := range page.Items {
			if item.Assignee == nil || *item.Assignee != "home-test-owner" || item.ID == "home-hidden-case" {
				t.Fatalf("unexpected case %+v", item)
			}
		}
	}
	tasks(owner, "", 12, true)
	tasks(owner, "?page=2", 1, false)
	tasks(peer, "", 0, false)
	tasks(outsider, "", 0, false)
	homeAccess := request("GET", "/api/home/access", owner, "", 200)
	if !strings.Contains(homeAccess.Body.String(), `"assign":true`) {
		t.Fatal("missing assignment access")
	}
	if strings.Contains(request("GET", "/api/home/access", outsider, "", 200).Body.String(), `"assign":true`) {
		t.Fatal("assignment granted to ordinary account")
	}
	mine := "/api/cases/workspace?ownership=mine&assignee=home-test-owner&batch=formal-home-fixture"
	if !strings.Contains(request("GET", mine, owner, "", 200).Body.String(), `"total":13`) || !strings.Contains(request("GET", mine, peer, "", 200).Body.String(), `"total":0`) {
		t.Fatal("personal scope mismatch")
	}
	const reminders = "/api/home/followups"
	const add = `{"action":"create","caseId":"home-case-1","title":"核对案件","dueAt":"2099-02-03T10:00:00+08:00"}`
	request("POST", reminders, owner, strings.Replace(add, "2099", "2000", 1), 400)
	request("POST", reminders, owner, strings.Replace(add, "home-case-1", "home-hidden-case", 1), 409)
	request("POST", reminders, peer, add, 409)
	var task struct{ ID string }
	if err := json.Unmarshal(request("POST", reminders, owner, add, 200).Body.Bytes(), &task); err != nil || task.ID == "" {
		t.Fatal("create failed")
	}
	request("POST", reminders, owner, add, 409)
	exec("UPDATE case_followup SET due_at=now()-interval '1 minute' WHERE case_id='home-case-1'")
	if !strings.Contains(request("GET", reminders, owner, "", 200).Body.String(), `"overdue":1`) {
		t.Fatal("missing overdue reminder")
	}
	for _, actor := range []string{peer, outsider} {
		if !strings.Contains(request("GET", reminders, actor, "", 200).Body.String(), `"total":0`) {
			t.Fatal("private task leaked")
		}
	}
	done := `{"action":"done","caseId":"home-case-1","id":"` + task.ID + `"}`
	request("POST", reminders, peer, done, 409)
	request("POST", reminders, owner, done, 200)
	request("POST", reminders, owner, done, 409)
	request("POST", reminders, owner, add, 200)
	exec("UPDATE collection_case SET current_assignee='home-test-peer' WHERE id='home-case-1'")
	exec("UPDATE collection_case SET current_assignee='home-test-owner' WHERE id='home-case-1'")
	if !strings.Contains(request("GET", reminders, owner, "", 200).Body.String(), `"total":0`) {
		t.Fatal("old reminder revived")
	}
	if err := json.Unmarshal(request("POST", reminders, owner, add, 200).Body.Bytes(), &task); err != nil {
		t.Fatal(err)
	}
	request("POST", reminders, owner, `{"action":"cancelled","caseId":"home-case-1","id":"`+task.ID+`"}`, 200)
	var cancelAudits int
	if err := db.QueryRow(ctx, "SELECT count(*) FROM pilot_audit WHERE department=$1 AND target=$2 AND action='case_followup_cancelled'", dept, task.ID).Scan(&cancelAudits); err != nil || cancelAudits != 1 {
		t.Fatal("missing cancellation audit", err)
	}
	const announcements = "/api/home/announcements"
	const body = `{"title":"隔离验收通知","body":"发布状态测试。"}`
	request(http.MethodPost, announcements, peer, body, 403)
	published := request(http.MethodPost, announcements, owner, body, 201)
	var announcement homeAnnouncement
	if err := json.Unmarshal(published.Body.Bytes(), &announcement); err != nil || announcement.ID == "" {
		t.Fatal("announcement ID missing", err)
	}
	request(http.MethodPut, announcements+"/"+announcement.ID+"/read", outsider, "", 204)
	peerPage := request(http.MethodGet, announcements, peer, "", 200)
	outsiderPage := request(http.MethodGet, announcements, outsider, "", 200)
	if !strings.Contains(peerPage.Body.String(), `"read":false`) || !strings.Contains(outsiderPage.Body.String(), `"read":true`) {
		t.Fatal("announcement receipt should be per employee")
	}
	const perf = "/api/performance"
	ownIdentity := request(http.MethodGet, "/api/me", owner, "", 200)
	peerIdentity := request(http.MethodGet, "/api/me", peer, "", 200)
	if !strings.Contains(ownIdentity.Body.String(), `"canSelectPerformanceDepartment":true`) ||
		!strings.Contains(peerIdentity.Body.String(), `"canSelectPerformanceDepartment":false`) {
		t.Fatal("performance scope capability should only be available to the configured system administrator")
	}
	if result := request(http.MethodGet, perf+"/departments", owner, "", 200); !strings.Contains(result.Body.String(), other) {
		t.Fatal("requested performance department not available")
	}
	request(http.MethodGet, perf+"/departments", peer, "", 403)
	request(http.MethodGet, perf+"/settlements?month=2094-10", peer, "", 403)
	request(http.MethodGet, perf+"/settlements?month=2094-10", owner, "", 200)
	request(http.MethodGet, perf+"/settlements?month=2094-10&department=missing", owner, "", 404)
	request(http.MethodGet, perf+"/settlements?month=2094-10&department="+other+"&department="+dept, owner, "", 400)
	request(http.MethodGet, perf+"/overview?month=2094-10&sort=recovery&department="+other, peer, "", 403)
	scope := "department=" + other
	rules := request(http.MethodGet, perf+"/rules?kind=weight&"+scope, owner, "", 200)
	if !strings.Contains(rules.Body.String(), `"canManage":true`) {
		t.Fatal("configured administrator should manage the selected department's rules")
	}
	access := request(http.MethodGet, perf+"/import-access?"+scope, owner, "", 200)
	if !strings.Contains(access.Body.String(), `"canImport":true`) {
		t.Fatal("configured administrator should manage the selected department's imports")
	}
	template := request(http.MethodGet, perf+"/import-template?"+scope, owner, "", 200)
	csv := template.Body.String() + "home-test-other,900.00,80.00,8.89,88,42.00\n"
	importQuery := "?month=2094-10&name=test.csv&" + scope
	checked := request(http.MethodPost, perf+"/import-preview"+importQuery, owner, csv, 200)
	var preview snapshotPreview
	if err := json.Unmarshal(checked.Body.Bytes(), &preview); err != nil || preview.RecoveredCents != 8000 {
		t.Fatal("unexpected scoped import preview", err)
	}
	request(http.MethodPost, perf+"/import-commit"+importQuery, peer, csv, 403, preview.Digest)
	request(http.MethodPost, perf+"/import-commit"+importQuery, owner, csv, 201, preview.Digest)
	batch := request(http.MethodPost, perf+"/settlements?"+scope, owner, `{"month":"2094-10"}`, 201)
	var change settlementChange
	if err := json.Unmarshal(batch.Body.Bytes(), &change); err != nil || change.ID == "" {
		t.Fatal("missing settlement creation result", err)
	}
	lock := perf + "/settlements/" + change.ID + "/lock"
	request(http.MethodPost, lock, owner, `{"revision":1}`, 404)
	request(http.MethodPost, lock+"?"+scope, peer, `{"revision":1}`, 403)
	request(http.MethodPost, lock+"?"+scope, owner, `{"revision":1}`, 200)
	payroll := request(http.MethodGet, perf+"/settlements/payroll?month=2094-10&"+scope, owner, "", 200)
	if !bytes.HasPrefix(payroll.Body.Bytes(), []byte("PK")) {
		t.Fatal("expected an XLSX export")
	}

	var audited bool
	err = db.QueryRow(ctx, `SELECT EXISTS(SELECT 1 FROM pilot_audit WHERE department=$1
		AND action='performance_payroll_exported' AND actor='公告测试管理员')`, other).Scan(&audited)
	if err != nil || !audited {
		t.Fatal("expected selected department and signed-in operator in payroll audit", err)
	}

	exec(`INSERT INTO pilot_performance_row(department,data_month,agent,principal_cents,recovered_cents,recovery_bps,weight_score,commission_cents)
	    VALUES ($1,'2094-10-01','other-fixture-employee',200,100,5000,9000,88)`, other)
	const report = "/api/performance?month=2094-10&sort=recovery"
	own := request(http.MethodGet, report, outsider, "", 200)
	if !strings.Contains(own.Body.String(), `"canViewDepartment":false`) || !strings.Contains(own.Body.String(), `"agent":"home-test-other"`) ||
		strings.Contains(own.Body.String(), "other-fixture-employee") {
		t.Fatalf("an employee should see their own report: %s", own.Body.String())
	}
	request(http.MethodGet, report+"&agent=home-test-owner", outsider, "", 403)
	request(http.MethodGet, report+"&format=csv", outsider, "", 403)
	request(http.MethodGet, "/api/admin/configuration", outsider, "", 403)
	state := request(http.MethodGet, "/api/admin/configuration", owner, "", 200)
	if strings.Count(state.Body.String(), "已生效") != 3 {
		t.Fatalf("configured administrators should be active: %s", state.Body.String())
	}
	request(http.MethodPost, "/api/cases/import-center/files", outsider, "", 403)
	request(http.MethodGet, "/api/performance/cpms-imports/assignment", outsider, "", 403)
	exec("UPDATE pilot_directory_person SET business_permissions=ARRAY['cpmsImport','performanceExport'] WHERE code='home-test-other'")
	request(http.MethodGet, "/api/performance/cpms-imports/assignment", outsider, "", 200)
	request(http.MethodPost, "/api/performance/cpms-imports/assignment/00000000-0000-4000-8000-000000000000/withdraw", outsider, `{}`, 403)
	request(http.MethodGet, "/api/performance/settlements?month=2094-10", outsider, "", 403)
	exported := request(http.MethodGet, report+"&format=csv", outsider, "", 200)
	if !strings.Contains(exported.Body.String(), "home-test-other") || strings.Contains(exported.Body.String(), "other-fixture-employee") {
		t.Fatal("export must use the same scope as the report")
	}
	exec("UPDATE pilot_directory_person SET business_permissions=array_append(business_permissions,'performanceDetail') WHERE code='home-test-other'")
	departmentReport := request(http.MethodGet, report, outsider, "", 200)
	if !strings.Contains(departmentReport.Body.String(), "other-fixture-employee") {
		t.Fatal("explicit department report grant must allow peer records")
	}

	// A department delegate can set a local rule, while a system administrator retains enterprise scope.
	exec("UPDATE pilot_directory_person SET communication_admin=true WHERE code='home-test-other'")
	defer exec("DELETE FROM pilot_communication_rule WHERE scope_department=$1 OR from_department IN ($1,$2) OR to_department IN ($1,$2)", other, dept)
	globalRule := `{"enabled":true,"mask":15}`
	localRule := `{"enabled":true,"mask":0,"scope":"formal-home-other"}`
	request(http.MethodPut, "/api/directory/rules/same", outsider, globalRule, 403)
	request(http.MethodPut, "/api/directory/rules/same", outsider, localRule, 200)
	request(http.MethodPut, "/api/directory/rules/same", outsider, `{"enabled":true,"mask":0,"scope":"formal-home-fixture"}`, 403)
	request(http.MethodPut, "/api/directory/rules/specified?create=1", owner,
		`{"enabled":true,"mask":11,"from":"formal-home-fixture","to":"formal-home-other"}`, 200)
	request(http.MethodPut, "/api/directory/rules/specified?create=1", owner,
		`{"enabled":true,"mask":11,"from":"formal-home-other","to":"formal-home-fixture"}`, 409)

	const third = "formal-home-third"
	exec("INSERT INTO workbench_department(id,name) VALUES ($1,$1)", third)
	defer exec("DELETE FROM workbench_department WHERE id=$1", third)
	defer exec("DELETE FROM pilot_communication_rule WHERE from_department=$1 OR to_department=$1", third)
	request(http.MethodPut, "/api/directory/rules/specified?create=1", owner,
		`{"enabled":true,"mask":15,"from":"formal-home-fixture","to":"formal-home-third"}`, 200)
	request(http.MethodDelete, "/api/directory/rules/specified", owner, "", 400)
	request(http.MethodDelete, "/api/directory/rules/specified?from="+dept+"&to="+third, owner, "", 200)
	rulesPage := request(http.MethodGet, "/api/directory", owner, "", 200)
	if !strings.Contains(rulesPage.Body.String(), `"kind":"specified","enabled":true,"mask":11`) {
		t.Fatal("one department pair must survive deletion of the other")
	}
	exec("UPDATE pilot_directory_person SET audit_reader=true WHERE code='home-test-peer'")
	events := request(http.MethodGet, "/api/directory/rule-activity?kind=same&scope="+other, peer, "", 200)
	if !strings.Contains(events.Body.String(), `"actor":"外部门员工"`) || !strings.Contains(events.Body.String(), `"mask":0`) {
		t.Fatalf("system audit should show the cross-department change and effective scope: %s", events.Body.String())
	}
	exec("UPDATE pilot_directory_person SET performance_settlement_admin=true WHERE code='home-test-other'")
	request(http.MethodGet, perf+"/settlements?month=2094-10", outsider, "", 200)
	request(http.MethodGet, perf+"/settlements?month=2094-10&department="+dept, outsider, "", 403)
	exec("UPDATE pilot_directory_person SET system_admin=false WHERE code='home-test-owner'")
	request(http.MethodGet, perf+"/departments", owner, "", 403)
	request(http.MethodGet, perf+"/settlements?month=2094-10&"+scope, owner, "", 403)

}
