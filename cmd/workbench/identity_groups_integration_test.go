package main

import (
	"bytes"
	"context"
	"crypto/hmac"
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
	"time"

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
	const pendingCode = "RTX-" + pendingSource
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
		exec("DELETE FROM pilot_audit WHERE department=ANY($1)", []string{deptA, deptB, "待确认部门"})
		exec("DELETE FROM pilot_directory_person WHERE code=ANY($1)", append(codes, pendingCode))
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
	authKey := bytes.Repeat([]byte{9}, 32)
	app, err := pilot.NewFormalRouter(db, fstest.MapFS{}, origin, authKey, pilot.FormalAdminSettings{RTXReviewerCode: codes[0]}, nil)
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
	func() {
		exec("UPDATE pilot_directory_person SET communication_admin=true WHERE code=$1", codes[0])
		defer exec("UPDATE pilot_directory_person SET communication_admin=false WHERE code=$1", codes[0])
		var enabled bool
		var mask int
		var from, to string
		if err := db.QueryRow(ctx, "SELECT enabled,mask,from_department,to_department FROM pilot_communication_rule WHERE kind='specified'").
			Scan(&enabled, &mask, &from, &to); err != nil {
			t.Fatal(err)
		}
		defer exec("UPDATE pilot_communication_rule SET enabled=$1,mask=$2,from_department=$3,to_department=$4 WHERE kind='specified'", enabled, mask, from, to)
		options := call("GET", "/api/directory", "", nil, cookies[0], 200)
		var directory struct{ Departments []struct{ ID string } }
		if err := json.Unmarshal(options.Body.Bytes(), &directory); err != nil {
			t.Fatal(err)
		}
		departments := map[string]bool{}
		for _, department := range directory.Departments {
			departments[department.ID] = true
		}
		if !departments[deptA] || !departments[deptB] || departments["team-a"] {
			t.Fatal("formal communication options must come from the organization directory")
		}
		save := func(from, to string, cookie *http.Cookie, status int) {
			body := []byte(fmt.Sprintf(`{"kind":"specified","enabled":true,"mask":3,"from":%q,"to":%q}`, from, to))
			call("PUT", "/api/directory/rules/specified", "application/json", body, cookie, status)
		}
		save(deptA, deptB, cookies[1], 403)
		save(deptA, deptA, cookies[0], 400)
		save(deptA, "不存在的部门", cookies[0], 400)
		save("team-a", "team-b", cookies[0], 400)
		save(deptA, deptB, cookies[0], 200)
		send := func(target string, cookie *http.Cookie, status int) {
			var body bytes.Buffer
			form := multipart.NewWriter(&body)
			if err := form.WriteField("body", "正式部门规则单向测试"); err != nil {
				t.Fatal(err)
			}
			if err := form.Close(); err != nil {
				t.Fatal(err)
			}
			call("POST", chat+"/peer-"+target, form.FormDataContentType(), body.Bytes(), cookie, status)
		}
		defer exec("DELETE FROM pilot_message WHERE department=$1", "direct:"+codes[0]+":"+codes[1])
		send(codes[1], cookies[0], 201)
		send(codes[0], cookies[1], 403)
	}()
	func() {
		const localGroupTitle = "测试部内部成员"
		const demoCode = "RTX-DEMO-CANDIDATE"
		const demoName = "同部门演示成员"
		localPeerName := call("GET", "/api/directory", "", nil, cookies[2], 200)
		if !strings.Contains(localPeerName.Body.String(), "跨群成员甲") {
			t.Fatal("same-department colleague missing from the formal directory")
		}
		exec("INSERT INTO pilot_directory_person(code,name,department,job,extension) VALUES ($1,$2,$3,'','')", demoCode, demoName, deptA)
		defer exec("DELETE FROM pilot_directory_person WHERE code=$1", demoCode)
		call("GET", chat+"/group-candidates", "", nil, cookies[0], 403)
		exec("UPDATE pilot_directory_person SET chat_create_group=true WHERE code=$1", codes[0])
		candidates := call("GET", chat+"/group-candidates", "", nil, cookies[0], 200)
		var eligible []struct{ Code string }
		if err := json.Unmarshal(candidates.Body.Bytes(), &eligible); err != nil || len(eligible) != 1 || eligible[0].Code != codes[2] {
			t.Fatal("only enabled, same-department formal accounts should appear in group candidates")
		}
		rejected := []byte(fmt.Sprintf(`{"title":%q,"members":[%q,%q]}`, localGroupTitle, codes[2], demoCode))
		call("POST", chat+"/groups", "application/json", rejected, cookies[0], 400)
		valid := []byte(fmt.Sprintf(`{"title":%q,"members":[%q]}`, localGroupTitle, codes[2]))
		created := call("POST", chat+"/groups", "application/json", valid, cookies[0], 201)
		var local struct{ Key string }
		if err := json.Unmarshal(created.Body.Bytes(), &local); err != nil || !strings.HasPrefix(local.Key, "group-") {
			t.Fatal("missing new group key")
		}
		defer func() {
			id := strings.TrimPrefix(local.Key, "group-")
			exec("DELETE FROM pilot_message WHERE department=$1", "group:"+id)
			exec("DELETE FROM pilot_chat_group WHERE id=$1::uuid", id)
			exec("DELETE FROM pilot_message WHERE department=$1", "direct:"+codes[0]+":"+codes[2])
		}()
		message := func(path, body string, cookie *http.Cookie) {
			t.Helper()
			var content bytes.Buffer
			form := multipart.NewWriter(&content)
			if err := form.WriteField("body", body); err != nil {
				t.Fatal(err)
			}
			if err := form.Close(); err != nil {
				t.Fatal(err)
			}
			call("POST", path, form.FormDataContentType(), content.Bytes(), cookie, 201)
		}
		directA, directB := chat+"/peer-"+codes[2], chat+"/peer-"+codes[0]
		message(directA, "正式私聊发出", cookies[0])
		message(directB, "正式私聊收到", cookies[2])
		if received := call("GET", directA, "", nil, cookies[0], 200); !strings.Contains(received.Body.String(), "正式私聊收到") {
			t.Fatal("formal private message did not arrive")
		}
		group := chat + "/" + local.Key
		message(group, "正式自建群消息", cookies[0])
		message(group, "正式自建群回复", cookies[2])
		if received := call("GET", group, "", nil, cookies[2], 200); !strings.Contains(received.Body.String(), "正式自建群消息") {
			t.Fatal("formal group message did not arrive at the invited account")
		}
		call("GET", group, "", nil, cookies[1], 404)
	}()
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
	// The source group now has a designated RTX steward, while B is an ordinary original member.
	exec("UPDATE workbench_registration SET managed_account=true WHERE source_id=ANY($1)", []string{memberA, memberB})
	exec("UPDATE pilot_directory_person SET system_admin=true WHERE code=$1", codes[0])
	exec("UPDATE pilot_directory_person SET chat_download=true WHERE code=$1", codes[2])
	adminRoute := "/api/admin/users/" + codes[1] + "/cross-department-chat"
	managed := chat + "/registered-" + id + "/group-management"
	memberPolicy := groupPath + "/group-management"
	groupMember := func(route, action, code string, cookie *http.Cookie, expected int) {
		t.Helper()
		payload := []byte(fmt.Sprintf(`{"action":%q,"members":[%q]}`, action, code))
		call("POST", route+"/members", "application/json", payload, cookie, expected)
	}
	patch := func(route, value string, cookie *http.Cookie, expected int) {
		t.Helper()
		call("PUT", route, "application/json", []byte(value), cookie, expected)
	}
	call("GET", managed, "", nil, cookies[1], 404)
	call("GET", memberPolicy, "", nil, cookies[2], 404)
	call("GET", managed, "", nil, cookies[0], 200)
	call("GET", memberPolicy+"/candidates", "", nil, cookies[1], 403)
	patch(memberPolicy, `{"announcement":"群成员不能发公告"}`, cookies[1], 403)
	patch(managed, `{"title":"正式群新名称","announcement":"群公告已发布","membersInvite":true}`, cookies[0], 200)
	groupInfo := call("GET", memberPolicy, "", nil, cookies[1], 200)
	if !strings.Contains(groupInfo.Body.String(), "群公告已发布") || !strings.Contains(groupInfo.Body.String(), "正式群新名称") {
		t.Fatal("original members did not see the current group name and announcement")
	}
	patch(memberPolicy, `{"membersInvite":false}`, cookies[1], 403)
	groupMember(managed, "promote", codes[1], cookies[0], 200)
	patch(memberPolicy, `{"announcement":"群管理员更新的公告"}`, cookies[1], 200)
	groupMember(memberPolicy, "remove", codes[0], cookies[1], 403)
	beforeGrant := call("GET", memberPolicy+"/candidates", "", nil, cookies[1], 200)
	if strings.Contains(beforeGrant.Body.String(), codes[2]) {
		t.Fatal("a group administrator without the account grant can see cross-department invite candidates")
	}
	groupMember(memberPolicy, "invite", codes[2], cookies[1], 400)
	patch(adminRoute, `{"allowed":true}`, cookies[1], 403)
	patch(adminRoute, `{"allowed":true}`, cookies[0], 200)
	afterGrant := call("GET", memberPolicy+"/candidates", "", nil, cookies[1], 200)
	if !strings.Contains(afterGrant.Body.String(), codes[2]) {
		t.Fatal("the configured account cannot invite an eligible cross-department colleague")
	}
	groupMember(memberPolicy, "invite", codes[2], cookies[1], 200)
	invited := call("GET", groupPath, "", nil, cookies[2], 200)
	if !strings.Contains(invited.Body.String(), `"rows":[]`) {
		t.Fatalf("new members should see an empty initial message window: %s", invited.Body.String())
	}
	listed := call("GET", chat, "", nil, cookies[2], 200)
	var receivedThreads []struct {
		Key, Last string
		Unread    int
	}
	if err := json.Unmarshal(listed.Body.Bytes(), &receivedThreads); err != nil {
		t.Fatal(err)
	}
	visibleGroup := false
	for _, thread := range receivedThreads {
		if chat+"/"+thread.Key == groupPath {
			visibleGroup = true
			if thread.Last != "" || thread.Unread != 0 {
				t.Fatal("group preview disclosed pre-join activity")
			}
		}
	}
	if !visibleGroup {
		t.Fatal("invited group is missing from the conversation list")
	}
	hidden := call("GET", groupPath+"/history?view=files", "", nil, cookies[2], 200)
	if strings.Contains(hidden.Body.String(), "group-test.txt") {
		t.Fatal("pre-join files are visible in shared-file history")
	}
	call("GET", fmt.Sprintf("%s/context?message=%d", groupPath, message.ID), "", nil, cookies[2], 404)
	call("GET", path, "", nil, cookies[2], 404)
	call("GET", path+"/preview", "", nil, cookies[2], 404)
	call("POST", groupPath+"/read", "application/json", []byte(fmt.Sprintf(`{"through":%d}`, message.ID)), cookies[2], 404)

	sendQuote := func(cookie *http.Cookie, expected int) {
		t.Helper()
		var body bytes.Buffer
		form := multipart.NewWriter(&body)
		if err := form.WriteField("body", "入群后可见消息"); err != nil {
			t.Fatal(err)
		}
		if err := form.WriteField("replyTo", fmt.Sprint(message.ID)); err != nil {
			t.Fatal(err)
		}
		if err := form.Close(); err != nil {
			t.Fatal(err)
		}
		call("POST", groupPath, form.FormDataContentType(), body.Bytes(), cookie, expected)
	}
	sendQuote(cookies[2], 400)
	sendQuote(cookies[1], 201)
	newWindow := call("GET", groupPath, "", nil, cookies[2], 200)
	if !strings.Contains(newWindow.Body.String(), "入群后可见消息") || strings.Contains(newWindow.Body.String(), "合成群消息") ||
		!strings.Contains(newWindow.Body.String(), `"replyTo":null`) {
		t.Fatalf("post-join replies must not disclose the original message: %s", newWindow.Body.String())
	}
	groupMember(managed, "demote", codes[1], cookies[0], 200)
	patch(memberPolicy, `{"announcement":"降级后无法发布"}`, cookies[1], 403)
	groupMember(managed, "remove", codes[2], cookies[0], 200)
	call("GET", groupPath, "", nil, cookies[2], 404)
	patch(adminRoute, `{"allowed":false}`, cookies[0], 200)
	groupMember(memberPolicy, "invite", codes[2], cookies[1], 400)
	// A roster administrator can configure an eligible cross-department group without joining its chat.
	patch("/api/admin/users/"+codes[0]+"/cross-department-chat", `{"allowed":true}`, cookies[0], 200)
	crossGroup := []byte(fmt.Sprintf(`{"title":"授权跨部门创群","members":[%q]}`, codes[1]))
	createdCross := call("POST", chat+"/groups", "application/json", crossGroup, cookies[0], 201)
	var cross struct{ Key string }
	if err := json.Unmarshal(createdCross.Body.Bytes(), &cross); err != nil || !strings.HasPrefix(cross.Key, "group-") {
		t.Fatal("expected a real cross-department group")
	}
	defer exec("DELETE FROM pilot_chat_group WHERE id=$1::uuid", strings.TrimPrefix(cross.Key, "group-"))
	call("GET", chat+"/"+cross.Key, "", nil, cookies[1], 200)
	call("GET", chat+"/"+cross.Key, "", nil, cookies[2], 404)

	exec("UPDATE pilot_directory_person SET account_enabled=false WHERE code=$1", codes[1])
	call("GET", groupPath, "", nil, cookies[1], 401)

	const rosterTitle = "待开通测试群"
	exec("INSERT INTO workbench_registration(source_id,source_login,display_name) VALUES ($1,'pending.synthetic','待开通测试姓名')", pendingSource)
	groupDraft(fmt.Sprintf(groupFields, inconsistentSource, rosterTitle, fmt.Sprintf("%q", pendingSource)))
	if err := importRTXGroups(ctx, db, draftPath); err != nil {
		t.Fatal(err)
	}
	registrationPath := filepath.Join(t.TempDir(), "registration.json")
	registration := fmt.Sprintf(`{"format":"workbench-rtx-registration-draft/v1","source":"Tencent RTX","accounts":[{"sourceUserId":%q}]}`, pendingSource)
	if err := os.WriteFile(registrationPath, []byte(registration), 0600); err != nil {
		t.Fatal(err)
	}
	for i := 0; i < 2; i++ {
		if err := registerDisabledRTX(ctx, db, registrationPath); err != nil {
			t.Fatal(err)
		}
	}
	var pendingGroup string
	if err := db.QueryRow(ctx, "SELECT id::text FROM pilot_chat_group WHERE rtx_source_id=$1", inconsistentSource).Scan(&pendingGroup); err != nil {
		t.Fatal(err)
	}
	if err := db.QueryRow(ctx, "SELECT EXISTS(SELECT 1 FROM pilot_directory_person p WHERE code=$1 AND NOT account_enabled AND NOT EXISTS (SELECT 1 FROM workbench_password WHERE account_code=p.code))", pendingCode).Scan(&exists); err != nil || !exists {
		t.Fatal("registration must create a disabled account without a password")
	}
	const users = "/api/admin/users"
	call("GET", users, "", nil, nil, 401)
	call("GET", users, "", nil, cookies[2], 403)
	exec("UPDATE pilot_directory_person SET system_admin=true WHERE code=ANY($1)", []string{codes[0], codes[2]})
	review := call("GET", users+"?status=disabled&q=pending.synthetic", "", nil, cookies[0], 200)
	var accounts struct {
		Items []struct {
			Code, Name, Department, Login       string
			Revision                            int
			Enabled, NeedsCredentials, Editable bool
		}
	}
	if err := json.Unmarshal(review.Body.Bytes(), &accounts); err != nil {
		t.Fatal(err)
	}
	if len(accounts.Items) != 1 {
		t.Fatal("designated administrator did not find the registered account")
	}
	pending := accounts.Items[0]
	if pending.Code != pendingCode || pending.Name != "待开通测试姓名" || pending.Department != "待确认部门" ||
		pending.Login != "pending.synthetic" || pending.Enabled || !pending.NeedsCredentials || !pending.Editable {
		t.Fatal("registered account fields are incomplete")
	}
	otherAdmin := call("GET", users+"?q="+pendingCode, "", nil, cookies[2], 200)
	if strings.Contains(otherAdmin.Body.String(), pendingCode) {
		t.Fatal("other department administrator can see the dormant account")
	}
	activationWithoutProfile := []byte(fmt.Sprintf(`{"enabled":true,"roles":[],"revision":%d}`, pending.Revision))
	call("PUT", users+"/"+pendingCode, "application/json", activationWithoutProfile, cookies[2], 404)
	call("PUT", users+"/"+pendingCode, "application/json", activationWithoutProfile, cookies[0], 400)
	registered := call("GET", chat, "", nil, cookies[0], 200)
	var rosters []struct {
		Key, Title string
		RosterOnly bool
		Members    []cases.Identity
	}
	if err := json.Unmarshal(registered.Body.Bytes(), &rosters); err != nil {
		t.Fatal(err)
	}
	found = false
	for _, thread := range rosters {
		if thread.Key == "registered-"+pendingGroup {
			found = thread.RosterOnly && thread.Title == rosterTitle && len(thread.Members) == 1 &&
				thread.Members[0].Name == pending.Name
		}
	}
	if !found {
		t.Fatal("designated administrator did not find the registered group roster")
	}
	otherThreads := call("GET", chat, "", nil, cookies[2], 200)
	if strings.Contains(otherThreads.Body.String(), rosterTitle) {
		t.Fatal("another administrator can see the registered group roster")
	}
	call("GET", chat+"/registered-"+pendingGroup, "", nil, cookies[0], 404)
	stewardPath := chat + "/registered-" + pendingGroup + "/group-management"
	steward := call("GET", stewardPath, "", nil, cookies[0], 200)
	if !strings.Contains(steward.Body.String(), `"role":"steward"`) {
		t.Fatal("configured roster administrator cannot manage a group they have not joined")
	}
	patch(stewardPath, `{"announcement":"已登记群公告"}`, cookies[0], 200)
	call("GET", chat+"/group-"+pendingGroup+"/history", "", nil, cookies[0], 404)
	call("GET", "/api/admin/rtx-roster", "", nil, cookies[0], 404)
	activation := []byte(fmt.Sprintf(`{"enabled":true,"roles":[],"revision":%d,"activation":{"name":"待开通测试姓名","department":%q,"username":"pending.synthetic","password":"Aa1*xxxx"}}`, pending.Revision, deptB))
	call("PUT", users+"/"+pendingCode, "application/json", activation, cookies[0], 200)
	if err := db.QueryRow(ctx, "SELECT EXISTS(SELECT 1 FROM workbench_password w JOIN pilot_directory_person p ON p.code=w.account_code WHERE p.code=$1 AND p.account_enabled AND NOT w.must_change_password AND length(w.digest)>0)", pendingCode).Scan(&exists); err != nil || !exists {
		t.Fatal("activation must enable the account with its initial password")
	}
	if err := db.QueryRow(ctx, "SELECT count(*) FROM workbench_chat_group_member WHERE group_id=$1::uuid", pendingGroup).Scan(&memberCount); err != nil || memberCount != 1 {
		t.Fatal("activated account did not become an eligible member of its original group")
	}

	// Supply a known CAPTCHA fixture and verify that the first sign-in opens the workspace.
	fingerprint := func(domain, value string) []byte {
		mac := hmac.New(sha256.New, authKey)
		mac.Write([]byte(domain + "\x00" + value))
		return mac.Sum(nil)
	}
	challenge := base64.RawURLEncoding.EncodeToString(bytes.Repeat([]byte{4}, 32))
	clientKey := "client:" + base64.RawURLEncoding.EncodeToString(fingerprint("client", "192.0.2.1"))
	exec("INSERT INTO workbench_captcha(id,answer,client_key,expires_at) VALUES ($1,$2,$3,$4)",
		challenge, fingerprint("captcha", challenge+":0372"), clientKey, time.Now().Add(time.Minute))
	exec("UPDATE workbench_password SET changed_at=now()-interval '25 hours' WHERE account_code=$1", pendingCode)
	login := []byte(fmt.Sprintf(`{"username":"pending.synthetic","password":"Aa1*xxxx","challenge":%q,"captcha":"0372"}`, challenge))
	signedIn := call("POST", "/api/login", "application/json", login, nil, 200)
	issuedCookies := signedIn.Result().Cookies()
	if len(issuedCookies) != 1 || !strings.Contains(signedIn.Body.String(), `"mustChangePassword":false`) {
		t.Fatal("the first sign-in must issue a normal workspace session")
	}
	call("GET", chat+"/group-"+pendingGroup, "", nil, issuedCookies[0], 200)
	call("POST", "/api/logout", "", nil, issuedCookies[0], 200)

	const demoToken = "synthetic-demo-access-token"
	demo := pilot.NewRouter(db, cases.DemoAccess{TeamAToken: demoToken}, fstest.MapFS{}, nil)
	req := httptest.NewRequest("GET", origin+groupPath, nil)
	req.Header.Set("Authorization", "Bearer "+demoToken)
	rec := httptest.NewRecorder()
	demo.ServeHTTP(rec, req)
	if rec.Code != 404 {
		t.Fatalf("demo user group request returned %d, expected 404", rec.Code)
	}
}
