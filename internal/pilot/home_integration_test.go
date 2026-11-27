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

func TestFormalHomepageAssignmentsAndAnnouncementRights(t *testing.T) {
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
	app := newRouter(service{db: db, formal: config, announcementPublisherCode: "home-test-owner", rtxReviewerCode: "home-test-peer"},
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
	request := func(method, path, user, body string, status int) *httptest.ResponseRecorder {
		t.Helper()
		req := httptest.NewRequest(method, origin+path, strings.NewReader(body))
		req.Header.Set("Origin", origin)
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
}
