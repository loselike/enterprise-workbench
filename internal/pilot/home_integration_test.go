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

	exec("UPDATE pilot_directory_person SET performance_settlement_admin=true WHERE code='home-test-other'")
	request(http.MethodGet, perf+"/settlements?month=2094-10", outsider, "", 200)
	request(http.MethodGet, perf+"/settlements?month=2094-10&department="+dept, outsider, "", 403)
	exec("UPDATE pilot_directory_person SET system_admin=false WHERE code='home-test-owner'")
	request(http.MethodGet, perf+"/departments", owner, "", 403)
	request(http.MethodGet, perf+"/settlements?month=2094-10&"+scope, owner, "", 403)

}
