package main

import (
	"bytes"
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"testing/fstest"

	"github.com/jackc/pgx/v5/pgxpool"

	"workbench.local/workbench/internal/cases"
	"workbench.local/workbench/internal/pilot"
)

func TestRTXGroups(t *testing.T) {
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

	exec := func(query string, args ...any) {
		t.Helper()
		if _, err := db.Exec(ctx, query, args...); err != nil {
			t.Fatal(err)
		}
	}
	const groupSource = "96540001"
	const inconsistentSource = "96540002"
	const memberA = "96541001"
	const memberB = "96541002"
	const outsider = "96541003"
	const pendingSource = "96541004"
	const deptA = "导入测试甲部"
	const deptB = "导入测试乙部"
	const tag = "合成跨部门协作群"
	ids := []string{memberA, memberB, outsider}
	codes := []string{"RTX-" + memberA, "RTX-" + memberB, "RTX-" + outsider}
	var storage string
	defer func() {
		if storage != "" {
			exec("DELETE FROM pilot_chat_read WHERE department=$1", storage)
			exec("DELETE FROM pilot_message WHERE department=$1", storage)
		}
		exec("DELETE FROM pilot_chat_group WHERE rtx_source_id=ANY($1)", []string{groupSource, inconsistentSource})
		exec("DELETE FROM workbench_registration WHERE source_id=ANY($1)", append(ids, pendingSource))
		exec("DELETE FROM pilot_audit WHERE department=ANY($1)", []string{deptA, deptB})
		exec("DELETE FROM pilot_directory_person WHERE code=ANY($1)", codes)
		exec("DELETE FROM workbench_department WHERE id=ANY($1)", []string{deptA, deptB})
	}()
	exec("INSERT INTO workbench_department(id,name) VALUES ($1,$1),($2,$2)", deptA, deptB)
	for _, id := range ids {
		exec("INSERT INTO workbench_registration(source_id,source_login) VALUES ($1,$1)", id)
	}

	draftPath := filepath.Join(t.TempDir(), "groups.json")
	groupDraft := func(groups ...string) {
		t.Helper()
		body := `{"format":"workbench-rtx-groups/v1","source":"Tencent RTX","groups":[` + strings.Join(groups, ",") + "]}"
		if err := os.WriteFile(draftPath, []byte(body), 0600); err != nil {
			t.Fatal(err)
		}
	}
	const groupFields = `{"sourceGroupId":"%s","name":"%s","memberSourceUserIds":[%s]}`
	groupA := fmt.Sprintf(groupFields, groupSource, tag, fmt.Sprintf("%q,%q", memberA, memberB))
	invalidGroup := fmt.Sprintf(groupFields, inconsistentSource, "无效成员测试群", `"99999999"`)
	groupDraft(groupA, invalidGroup)
	if err := importRTXGroups(ctx, db, draftPath); err == nil {
		t.Fatal("accepted an unregistered member")
	}
	var exists bool
	if err := db.QueryRow(ctx, "SELECT EXISTS(SELECT 1 FROM pilot_chat_group WHERE rtx_source_id=$1)", groupSource).Scan(&exists); err != nil || exists {
		t.Fatal("the partially valid roster did not roll back")
	}
	groupDraft(groupA)
	for i := 0; i < 2; i++ {
		if err := importRTXGroups(ctx, db, draftPath); err != nil {
			t.Fatal(err)
		}
	}
	groupDraft(fmt.Sprintf(groupFields, groupSource, tag, fmt.Sprintf("%q,%q,%q", memberA, memberB, outsider)))
	if err := importRTXGroups(ctx, db, draftPath); err == nil {
		t.Fatal("changed a roster through an idempotent import")
	}

	var id string
	if err := db.QueryRow(ctx, "SELECT id::text FROM pilot_chat_group WHERE rtx_source_id=$1", groupSource).Scan(&id); err != nil {
		t.Fatal(err)
	}
	storage = "group:" + id
	var memberCount int
	if err := db.QueryRow(ctx, "SELECT count(*) FROM workbench_chat_group_member WHERE group_id=$1::uuid", id).Scan(&memberCount); err != nil || memberCount != 0 {
		t.Fatal("pending accounts were added as active chat members")
	}

	cookies := make([]*http.Cookie, 0, len(ids))
	for i, person := range []struct{ name, dept string }{
		{"跨群成员甲", deptA}, {"跨群成员乙", deptB}, {"跨群外员工", deptA},
	} {
		err := identityCommand(ctx, db, []string{
			"provision", "--source-id", ids[i], "--name", person.name, "--department", person.dept,
		}, strings.NewReader("synthetic-password-for-test1"))
		if err != nil {
			t.Fatal(err)
		}
		exec("UPDATE workbench_password SET must_change_password=false WHERE account_code=$1", codes[i])
		secret := make([]byte, 32)
		if _, err := rand.Read(secret); err != nil {
			t.Fatal(err)
		}
		digest := sha256.Sum256(secret)
		exec("INSERT INTO pilot_browser_session(token_hash,account_code,expires_at,formal) VALUES ($1,$2,now()+interval '1 hour',true)", digest[:], codes[i])
		cookies = append(cookies, &http.Cookie{Name: "__Host-workbench-session", Value: base64.RawURLEncoding.EncodeToString(secret)})
	}
	exec("UPDATE pilot_directory_person SET chat_download=true WHERE code=$1", codes[1])

	const origin = "https://workbench.test"
	app, err := pilot.NewFormalRouter(db, fstest.MapFS{}, origin, bytes.Repeat([]byte{9}, 32), codes[0])
	if err != nil {
		t.Fatal(err)
	}
	call := func(method, path, media string, body []byte, cookie *http.Cookie, expected int) *httptest.ResponseRecorder {
		t.Helper()
		req := httptest.NewRequest(method, origin+path, bytes.NewReader(body))
		req.Header.Set("Origin", origin)
		req.Header.Set("Content-Type", media)
		if cookie != nil {
			req.AddCookie(cookie)
		}
		result := httptest.NewRecorder()
		app.ServeHTTP(result, req)
		if result.Code != expected {
			t.Fatalf("%s %s returned %d, expected %d: %s", method, path, result.Code, expected, result.Body.String())
		}
		return result
	}
	const chat = "/api/chat"
	groupPath := chat + "/group-" + id
	list := call("GET", chat, "", nil, cookies[0], 200)
	var threads []struct {
		Title    string
		Imported bool
		Members  []cases.Identity
	}
	if err := json.Unmarshal(list.Body.Bytes(), &threads); err != nil {
		t.Fatal(err)
	}
	found := false
	for _, thread := range threads {
		if thread.Title == tag {
			found = thread.Imported && len(thread.Members) == 2 &&
				thread.Members[0].Department == deptA && thread.Members[1].Department == deptB
			break
		}
	}
	if !found {
		t.Fatal("group list did not expose the correct scope and actual member departments")
	}
	outside := call("GET", chat, "", nil, cookies[2], 200)
	if strings.Contains(outside.Body.String(), tag) {
		t.Fatal("non-member can see the group in the conversation list")
	}
	call("GET", groupPath, "", nil, cookies[2], 404)
	call("GET", groupPath+"/history", "", nil, cookies[2], 404)
	call("POST", groupPath, "", nil, cookies[2], 404)
	call("POST", groupPath+"/read", "", nil, cookies[2], 404)
	var messageBody bytes.Buffer
	writer := multipart.NewWriter(&messageBody)
	if err := writer.WriteField("body", "合成群消息"); err != nil {
		t.Fatal(err)
	}
	file, err := writer.CreateFormFile("file", "group-test.txt")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := file.Write([]byte("group attachment")); err != nil {
		t.Fatal(err)
	}
	if err := writer.Close(); err != nil {
		t.Fatal(err)
	}
	sent := call("POST", groupPath, writer.FormDataContentType(), messageBody.Bytes(), cookies[0], 201)
	var message struct{ ID int64 }
	if err := json.Unmarshal(sent.Body.Bytes(), &message); err != nil || message.ID == 0 {
		t.Fatal("missing message ID")
	}
	history := call("GET", groupPath+"/history?q="+url.QueryEscape("合成群消息"), "", nil, cookies[1], 200)
	if !strings.Contains(history.Body.String(), "合成群消息") {
		t.Fatal("registered member in a different department could not read the message")
	}
	path := fmt.Sprintf("%s/attachments/%d", groupPath, message.ID)
	call("GET", path, "", nil, cookies[0], 403)
	call("GET", path, "", nil, cookies[2], 404)
	call("GET", path+"/preview", "", nil, cookies[2], 404)
	attachment := call("GET", path, "", nil, cookies[1], 200)
	if attachment.Body.String() != "group attachment" {
		t.Fatal("member did not receive the expected attachment")
	}
	call("POST", groupPath+"/read", "application/json", []byte(fmt.Sprintf(`{"through":%d}`, message.ID)), cookies[1], 200)
	departmentFeed := call("GET", chat+"/department", "", nil, cookies[1], 200)
	if strings.Contains(departmentFeed.Body.String(), "合成群消息") {
		t.Fatal("group traffic leaked into the member department")
	}
	exec("UPDATE pilot_directory_person SET account_enabled=false WHERE code=$1", codes[1])
	call("GET", groupPath, "", nil, cookies[1], 401)

	const rosterPath = "/api/admin/rtx-roster"
	exec("INSERT INTO workbench_registration(source_id,source_login,display_name) VALUES ($1,'pending.synthetic','待开通测试姓名')", pendingSource)
	groupDraft(fmt.Sprintf(groupFields, inconsistentSource, "待开通测试群", fmt.Sprintf("%q,%q", pendingSource, memberA)))
	if err := importRTXGroups(ctx, db, draftPath); err != nil {
		t.Fatal(err)
	}
	call("GET", rosterPath, "", nil, nil, 401)
	call("GET", rosterPath, "", nil, cookies[2], 403)
	exec("UPDATE pilot_directory_person SET system_admin=true WHERE code=ANY($1)", []string{codes[0], codes[2]})
	call("GET", rosterPath, "", nil, cookies[2], 403)
	review := call("GET", rosterPath, "", nil, cookies[0], 200)
	var payload struct {
		People []struct {
			ID, DisplayName string
			Pending         bool
		}
		Groups []struct {
			ID      string
			Members []string
		}
	}
	if err := json.Unmarshal(review.Body.Bytes(), &payload); err != nil {
		t.Fatal(err)
	}
	if len(payload.Groups) != 1 || payload.Groups[0].ID != inconsistentSource || len(payload.Groups[0].Members) != 2 ||
		len(payload.People) != 2 || !payload.People[1].Pending || payload.People[1].ID != pendingSource ||
		payload.People[1].DisplayName != "待开通测试姓名" || review.Header().Get("Cache-Control") != "no-store" {
		t.Fatal("review did not return the pending roster and its group membership safely")
	}
	me := call("GET", "/api/me", "", nil, cookies[0], 200)
	if !strings.Contains(me.Body.String(), `"rtxReviewer":true`) {
		t.Fatal("the appointed roster reviewer cannot see the review entry")
	}
	const demoToken = "synthetic-demo-access-token"
	demo := pilot.NewRouter(db, cases.DemoAccess{TeamAToken: demoToken}, fstest.MapFS{})
	req := httptest.NewRequest("GET", origin+groupPath, nil)
	req.Header.Set("Authorization", "Bearer "+demoToken)
	rec := httptest.NewRecorder()
	demo.ServeHTTP(rec, req)
	if rec.Code != 404 {
		t.Fatalf("demo user group request returned %d, expected 404", rec.Code)
	}
}
