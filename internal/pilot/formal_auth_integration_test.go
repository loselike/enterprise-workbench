package pilot

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"image/png"
	"net/http"
	"net/http/httptest"
	"os"
	"slices"
	"strings"
	"testing"
	"testing/fstest"

	"github.com/jackc/pgx/v5/pgxpool"

	"workbench.local/workbench/internal/admin/store"
	"workbench.local/workbench/internal/cases"
	"workbench.local/workbench/internal/identity"
)

func TestFormalAuthentication(t *testing.T) {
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
	const (
		origin    = "https://workbench.test"
		dept      = "合成登记测试部"
		deptName  = "合成登记测试部（展示名）"
		code      = "test-formal-employee"
		employee  = "合成登记员工"
		username  = "test.workbench.auth"
		temporary = "test-temporary-password1"
		permanent = "chat12!x"
	)
	exec := func(query string, args ...any) {
		t.Helper()
		if _, err := db.Exec(ctx, query, args...); err != nil {
			t.Fatal(err)
		}
	}
	defer func() {
		exec("DELETE FROM pilot_audit WHERE department=$1", dept)
		exec("DELETE FROM pilot_login_event WHERE department=$1", dept)
		exec("DELETE FROM pilot_directory_person WHERE code=$1", code)
		exec("DELETE FROM workbench_department WHERE id=$1", dept)
		exec("DELETE FROM workbench_auth_rate")
		exec("DELETE FROM workbench_captcha")
	}()
	exec("INSERT INTO workbench_department(id,name) VALUES ($1,$2)", dept, deptName)
	exec("INSERT INTO pilot_directory_person(code,name,department,job,extension) VALUES ($1,$2,$3,'','')", code, employee, dept)
	password, err := identity.HashPassword(temporary)
	if err != nil {
		t.Fatal(err)
	}
	exec("INSERT INTO workbench_password(account_code,username,salt,digest) VALUES ($1,$2,$3,$4)", code, username, password.Salt, password.Digest)

	config, err := newFormalAuth(origin, bytes.Repeat([]byte{7}, 32))
	if err != nil {
		t.Fatal(err)
	}
	app := newRouter(service{db: db, formal: config}, cases.DemoAccess{}, fstest.MapFS{})
	request := func(method, path, from string, body any, cookies ...*http.Cookie) *httptest.ResponseRecorder {
		t.Helper()
		payload, err := json.Marshal(body)
		if err != nil {
			t.Fatal(err)
		}
		req := httptest.NewRequest(method, origin+path, bytes.NewReader(payload))
		if from != "" {
			req.Header.Set("Origin", from)
		}
		req.Header.Set("Content-Type", "application/json")
		for _, cookie := range cookies {
			req.AddCookie(cookie)
		}
		result := httptest.NewRecorder()
		app.ServeHTTP(result, req)
		return result
	}
	expect := func(response *httptest.ResponseRecorder, status int) {
		t.Helper()
		if response.Code != status {
			t.Fatalf("expected HTTP %d, got %d: %s", status, response.Code, response.Body.String())
		}
	}

	challenge := func(minutes int) string {
		t.Helper()
		id, _, err := newBrowserSession()
		if err != nil {
			t.Fatal(err)
		}
		if err := store.New(db).StoreCaptcha(ctx, store.StoreCaptchaParams{
			ID: id, ClientKey: config.rateKey("client", "192.0.2.1"),
			Answer: config.fingerprint("captcha", id+":0372"), ExpiresAt: future(minutes),
		}); err != nil {
			t.Fatal(err)
		}
		return id
	}
	login := func(name, password, id, answer string) *httptest.ResponseRecorder {
		t.Helper()
		return request("POST", "/api/login", origin, map[string]string{
			"username": name, "password": password, "challenge": id, "captcha": answer,
		})
	}
	getCookie := func(response *httptest.ResponseRecorder) *http.Cookie {
		t.Helper()
		expect(response, http.StatusOK)
		cookies := response.Result().Cookies()
		if len(cookies) != 1 || cookies[0].Name != formalSessionCookie || !cookies[0].HttpOnly || !cookies[0].Secure ||
			cookies[0].SameSite != http.SameSiteStrictMode || cookies[0].Path != "/" || cookies[0].Domain != "" {
			t.Fatal("formal session cookie does not have required protections")
		}
		return cookies[0]
	}

	expect(request("GET", "/api/me", "", nil), 401)
	expect(request("GET", "/api/me/profile", "", nil), 401)
	expect(request("POST", "/api/login/captcha", "https://other.test", nil), 403)
	expect(request("POST", "/api/login", "", nil), 403)
	issued := request("POST", "/api/login/captcha", origin, nil)
	expect(issued, 200)
	var imageResult map[string]string
	if err := json.Unmarshal(issued.Body.Bytes(), &imageResult); err != nil {
		t.Fatal(err)
	}
	raw, err := base64.StdEncoding.DecodeString(imageResult["image"])
	if len(imageResult) != 2 || len(imageResult["id"]) != 43 || err != nil || issued.Header().Get("Cache-Control") != "no-store" {
		t.Fatal("invalid public CAPTCHA response")
	}
	if _, err := png.Decode(bytes.NewReader(raw)); err != nil {
		t.Fatal(err)
	}

	id := challenge(3)
	expect(login(username, temporary, id, "incorrect"), 401)
	expect(login(username, temporary, id, "0372"), 401)
	expect(login(username, temporary, challenge(-1), "0372"), 401)
	wrongPassword := login(username, "incorrect-password", challenge(3), "0372")
	unknownUser := login("test.unknown", temporary, challenge(3), "0372")
	expect(wrongPassword, 401)
	expect(unknownUser, 401)
	if wrongPassword.Body.String() != unknownUser.Body.String() {
		t.Fatal("login failures expose account existence")
	}

	demoReq := httptest.NewRequest("GET", origin+"/api/me", nil)
	demoReq.Header.Set("Authorization", "Bearer nonworking-test-credential")
	demoResult := httptest.NewRecorder()
	app.ServeHTTP(demoResult, demoReq)
	expect(demoResult, 401)
	demoSecret, demoDigest, err := newBrowserSession()
	if err != nil {
		t.Fatal(err)
	}
	exec("INSERT INTO pilot_browser_session(token_hash,account_code,expires_at) VALUES ($1,$2,now()+interval '1 hour')", demoDigest, "E001")
	defer exec("DELETE FROM pilot_browser_session WHERE token_hash=$1", demoDigest)
	expect(request("GET", "/api/me", "", nil, &http.Cookie{Name: formalSessionCookie, Value: demoSecret}), 401)

	id = challenge(3)
	start := login(username, temporary, id, "0372")
	cookie := getCookie(start)
	if !strings.Contains(start.Body.String(), `"mustChangePassword":true`) {
		t.Fatal("initial login must require password change")
	}
	expect(login(username, temporary, id, "0372"), 401)
	expect(request("GET", "/api/me", "", nil, cookie), 200)
	expect(request("GET", "/api/me/profile", "", nil, cookie), 403)
	expect(request("GET", "/api/directory", "", nil, cookie), 403)
	exec("UPDATE workbench_password SET changed_at=now()-interval '25 hours' WHERE account_code=$1", code)
	expect(request("GET", "/api/me", "", nil, cookie), 401)
	exec("UPDATE workbench_password SET changed_at=now() WHERE account_code=$1", code)
	expect(request("POST", "/api/me/password", origin, map[string]string{"current": temporary, "next": "abc12345"}, cookie), 400)
	change := map[string]string{"current": temporary, "next": permanent}
	expect(request("POST", "/api/me/password", "https://other.test", change, cookie), 403)
	expect(request("POST", "/api/me/password", origin, change, cookie), 200)
	expect(request("GET", "/api/me", "", nil, cookie), 401)
	expect(login(username, temporary, challenge(3), "0372"), 401)
	next := login(username, permanent, challenge(3), "0372")
	cookie = getCookie(next)
	if !strings.Contains(next.Body.String(), `"mustChangePassword":false`) {
		t.Fatal("rotated account is still limited to password change")
	}
	expect(request("GET", "/api/me", "", nil, cookie), 200)
	profile := request("GET", "/api/me/profile?code=E001", "", nil, cookie)
	expect(profile, 200)
	var ownDetails personalProfile
	if err := json.Unmarshal(profile.Body.Bytes(), &ownDetails); err != nil ||
		ownDetails.Code != code || ownDetails.Name != employee || ownDetails.Login != username ||
		ownDetails.Department != deptName || ownDetails.Job != "" || ownDetails.Extension != "" ||
		!slices.Equal(ownDetails.Roles, []string{"普通员工"}) || profile.Header().Get("Cache-Control") != "no-store" {
		t.Fatal("formal profile must return only details for the signed-in account")
	}
	directory := request("GET", "/api/directory", "", nil, cookie)
	expect(directory, 200)
	var payload struct{ People []directoryPerson }
	if err := json.Unmarshal(directory.Body.Bytes(), &payload); err != nil || len(payload.People) != 1 || payload.People[0].Department != dept {
		t.Fatal("formal directory must include registered staff only")
	}
	threads := request("GET", "/api/chat", "", nil, cookie)
	expect(threads, 200)
	if !strings.Contains(threads.Body.String(), employee) || strings.Contains(threads.Body.String(), "演示员工") {
		t.Fatal("formal department chat returned incorrect members")
	}
	expect(request("GET", "/api/admin/users", "", nil, cookie), 403)
	expect(request("GET", "/api/admin/login-logs", "", nil, cookie), 403)
	expect(request("GET", "/api/cases/case-a/trace", "", nil, cookie), 404)

	t.Run("system administrator can manage cross-department staff pairs without communication role", func(t *testing.T) {
		const adminCode, peerCode = "test-formal-policy-admin", "test-formal-policy-peer"
		const adminName, peerName, otherDept = "合成通信管理员", "合成通信员工", "合成通信测试部"
		exec("INSERT INTO workbench_department(id,name) VALUES ($1,$1)", otherDept)
		t.Cleanup(func() {
			exec("DELETE FROM pilot_person_communication WHERE first_code=$1 OR second_code=$1", peerCode)
			exec("DELETE FROM pilot_audit WHERE department=$1", otherDept)
			exec("DELETE FROM pilot_directory_person WHERE code IN ($1,$2)", adminCode, peerCode)
			exec("DELETE FROM workbench_department WHERE id=$1", otherDept)
		})
		exec(`INSERT INTO pilot_directory_person(code,name,department,job,extension,system_admin)
		    VALUES ($1,$2,$5,'','',true),($3,$4,$5,'','',false)`, adminCode, adminName, peerCode, peerName, otherDept)
		exec(`INSERT INTO workbench_password(account_code,username,salt,digest,must_change_password)
		    VALUES ($1,$1,$3,$4,false),($2,$2,$3,$4,false)`, adminCode, peerCode, password.Salt, password.Digest)
		token, digest, err := newBrowserSession()
		if err != nil {
			t.Fatal(err)
		}
		exec("INSERT INTO pilot_browser_session(token_hash,account_code,expires_at,formal) VALUES ($1,$2,now()+interval '1 hour',true)", digest, adminCode)
		adminCookie := &http.Cookie{Name: formalSessionCookie, Value: token}

		const pair = "/api/directory/communication-pair"
		adminDirectory := request("GET", "/api/directory", "", nil, adminCookie)
		expect(adminDirectory, 200)
		if !strings.Contains(adminDirectory.Body.String(), `"canManage":true`) ||
			!strings.Contains(adminDirectory.Body.String(), `"canManagePairs":true`) ||
			!strings.Contains(adminDirectory.Body.String(), `"canManageChatAccess":false`) {
			t.Fatal("system administrator must manage direct chat without acquiring attachment or group permissions")
		}
		expect(request("PUT", pair, origin, map[string]any{"from": code, "to": peerCode, "mask": 0}, cookie), 403)
		expect(request("PUT", pair, origin, map[string]any{"from": code, "to": peerCode, "mask": 0}, adminCookie), 200)
		state := request("GET", pair+"?from="+code+"&to="+peerCode, "", nil, adminCookie)
		expect(state, 200)
		if !strings.Contains(state.Body.String(), `"mask":0`) || !strings.Contains(state.Body.String(), `"policySource":"人员设置"`) {
			t.Fatalf("pair denial must be effective for the two employees: %s", state.Body.String())
		}
		expect(request("PUT", pair, origin, map[string]any{"from": adminCode, "to": code, "mask": 0}, adminCookie), 403)
		adminState := request("GET", pair+"?from="+code+"&to="+adminCode, "", nil, adminCookie)
		expect(adminState, 200)
		if !strings.Contains(adminState.Body.String(), `"mask":15`) || !strings.Contains(adminState.Body.String(), `"protected":true`) {
			t.Fatalf("direct chat with an administrator must be protected: %s", adminState.Body.String())
		}
		expect(request("PUT", pair, origin, map[string]any{"from": code, "to": "E002", "mask": 0}, adminCookie), 400)
		exec("UPDATE pilot_directory_person SET account_enabled=false WHERE code=$1", peerCode)
		expect(request("GET", pair+"?from="+code+"&to="+peerCode, "", nil, adminCookie), 400)
		expect(request("PUT", pair, origin, map[string]any{"from": code, "to": peerCode, "mask": 15}, adminCookie), 400)
		exec("UPDATE pilot_directory_person SET system_admin=false WHERE code=$1", adminCode)
		expect(request("PUT", pair, origin, map[string]any{"from": code, "to": peerCode, "mask": 15}, adminCookie), 403)
	})

	explicitLogout := request("POST", "/api/logout", origin, nil, cookie)
	expect(explicitLogout, 200)
	expect(request("GET", "/api/me", "", nil, cookie), 401)
	another := getCookie(login(username, permanent, challenge(3), "0372"))
	exec("UPDATE pilot_directory_person SET account_enabled=false WHERE code=$1", code)
	expect(request("GET", "/api/me", "", nil, another), 401)
	expect(login(username, permanent, challenge(3), "0372"), 401)
	for i := 0; i < 2; i++ {
		expect(login(username, permanent, challenge(3), "0372"), 401)
	}
	expect(login(username, permanent, challenge(3), "0372"), 429)

	var salt, digest []byte
	if err := db.QueryRow(ctx, "SELECT salt,digest FROM workbench_password WHERE account_code=$1", code).Scan(&salt, &digest); err != nil {
		t.Fatal(err)
	}
	if slices.Equal(salt, password.Salt) || len(digest) != 32 || bytes.Contains(digest, []byte(permanent)) {
		t.Fatal("password rotation failed to store fresh salted digest")
	}
}
