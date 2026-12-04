"""Read-only deployment probes. The optional protocol run uses disposable pilot records."""
import base64
import csv
import io
import json
import os
import sys
import uuid
from concurrent.futures import ThreadPoolExecutor
from datetime import date, datetime, timedelta, timezone
from http.cookies import SimpleCookie
from xml.etree import ElementTree
from zipfile import ZIP_DEFLATED, ZipFile
from urllib.error import HTTPError
from urllib.parse import quote
from urllib.request import Request, urlopen

base = os.getenv("WB_TEST_BASE", "http://127.0.0.1:18147")
token_a = os.environ["WB_DEMO_TEAM_A_TOKEN"]
token_a2 = os.environ["WB_DEMO_TEAM_A_SECOND_TOKEN"]
token_b = os.environ["WB_DEMO_TEAM_B_TOKEN"]


def request(path, token=None, payload=None, expected=200, extra_headers=None, method=None):
    headers = {"Authorization": "Bearer " + token} if token else {}
    headers.update(extra_headers or {})
    if isinstance(payload, dict):
        headers["Content-Type"] = "application/json"
        payload = json.dumps(payload).encode()
    try:
        response = urlopen(Request(base + path, data=payload, headers=headers, method=method), timeout=6)
    except HTTPError as exc:
        response = exc
    with response:
        statuses = expected if isinstance(expected, tuple) else (expected,)
        assert response.status in statuses, (path, response.status, expected, response.read())
        data = response.read()
        return json.loads(data) if response.headers.get_content_type() == "application/json" else data


def sign_in_cookie(token):
    req = Request(base + "/api/login", headers={"Authorization": "Bearer " + token}, method="POST")
    with urlopen(req, timeout=6) as response:
        cookie = SimpleCookie(response.headers["Set-Cookie"])["__Secure-workbench-session"]
        assert cookie["secure"] and cookie["httponly"] and cookie["samesite"] == "Strict"
        assert int(cookie["max-age"]) == 30 * 24 * 60 * 60
        assert not cookie["path"] and not cookie["domain"]
        return {"Cookie": f"{cookie.key}={cookie.value}"}

def set_file_permissions(path, token, policy):
    revision = request(path, token)["permissions"]["revision"]
    return request(path + "/permissions", token, policy, extra_headers={"If-Match": revision}, method="PUT")


def fixture_workbook(template, rows):
    sheet = '<?xml version="1.0" encoding="UTF-8"?>' + (
        '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>'
        + "".join(
            f'<row r="{n}"><c r="A{n}" t="inlineStr"><is><t>{first}</t></is></c>'
            f'<c r="B{n}" t="inlineStr"><is><t>{second}</t></is></c></row>'
            for n, (first, second) in enumerate(rows, start=1)
        ) + "</sheetData></worksheet>"
    )
    output = io.BytesIO()
    with ZipFile(io.BytesIO(template)) as source, ZipFile(output, "w", ZIP_DEFLATED) as target:
        for name in source.namelist():
            target.writestr(name, sheet.encode() if name == "xl/worksheets/sheet1.xml" else source.read(name))
    return output.getvalue()


def worksheet_values(workbook):
    namespace = {"s": "http://schemas.openxmlformats.org/spreadsheetml/2006/main"}
    with ZipFile(io.BytesIO(workbook)) as source:
        shared = ElementTree.fromstring(source.read("xl/sharedStrings.xml"))
        strings = ["".join(text.text or "" for text in item.findall(".//s:t", namespace)) for item in shared]
        sheet = ElementTree.fromstring(source.read("xl/worksheets/sheet1.xml"))
        return [
            [strings[int(cell.findtext("s:v", namespaces=namespace))]
             if cell.get("t") == "s" else cell.findtext("s:v", namespaces=namespace)
             for cell in row]
            for row in sheet.findall("s:sheetData/s:row", namespace)
        ]


assert "企业综合协同工作台".encode() in request("/")
assert request("/healthz") == {"status": "ok"}
assert request("/api/me", token_a)["department"] == "team-a"
assert request("/api/me", token_a2)["department"] == "team-a"
admin = "/api/admin"
admin_users = admin + "/users"
operations = admin + "/operation-logs"
logins = admin + "/login-logs"
request(admin_users, expected=401)
request(admin_users, token_a2, expected=403)
request(operations, token_a2, expected=403)
request(logins, token_b, expected=403)
request(admin + "/roles", token_a2, expected=403)
request(admin + "/roles?members=1", token_a2, expected=403)
roles = request(admin + "/roles", token_a)
assert [item["id"] for item in roles if item["assignable"]] == ["communication", "performanceRules", "settlement", "caseAssignee", "caseImport", "caseAssign", "caseReassign", "cpmsImport", "cpmsWithdraw", "performanceDetail", "performanceExport"]
assert [item["id"] for item in roles if not item["assignable"]] == ["system", "audit"]
assert [item["code"] for item in request(admin_users + "?role=audit", token_a)["items"]] == ["E001"]
for role in request(admin + "/roles?members=1", token_a):
    members = request(admin_users + "?size=50&role=" + role["id"], token_a)
    assert not members["hasNext"] and role["memberCount"] == len(members["items"])
request(admin_users + "?role=invalid", token_a, expected=400)
request(admin_users + "?size=7", token_a, expected=400)
assert request(admin_users + "?status=pending&size=10", token_a)["items"] == []
request(operations + "?module=invalid", token_a, expected=400)
request(operations + "?cursor=not-a-cursor", token_a, expected=400)
request(operations + "/export", token_a2, {}, 403, method="POST")
request(logins + "/export", token_b, {}, 403, method="POST")
account_list = request(admin_users, token_a)["items"]
assert [item["code"] for item in account_list] == ["E001", "E002"]
assert account_list[0]["systemAdmin"] and account_list[0]["auditReader"] and not account_list[0]["editable"]
assert account_list[1]["enabled"] and account_list[1]["editable"]
request(operations + "?from=2026-11-27&to=2026-11-26", token_a, expected=400)
request(logins + "?result=invalid", token_a, expected=400)
request(logins + "?accountType=invalid", token_a, expected=400)

for path in ("/api/messages", "/api/files", "/api/cases", "/api/cases/case-a/trace", "/api/performance"):
    request(path, expected=401)
assert request("/api/cases/case-a/trace", token_a)["batch"]["sourceBatchCode"] == "DEMO-BATCH-A"
request("/api/cases/case-a/trace", token_b, expected=404)
assert request("/api/cases?q=DEMO-SERIAL-A", token_a)[0]["id"] == "case-a"
assert request("/api/cases?q=DEMO-SERIAL-A", token_b) == []
workspace = "/api/cases/workspace"
request(workspace, expected=401)
request(workspace + "/options", expected=401)
fixture_filters = "?q=DEMO-SERIAL-A&batch=demo-batch-a&system=CCDS&ownership=assigned"
scoped = request(workspace + fixture_filters, token_a)
assert scoped["total"] == 1 and scoped["rows"][0]["system"] == "CCDS"
assert request(workspace + fixture_filters, token_b) == {"rows": [], "total": 0, "page": 1}
assert request(workspace + "?q=DEMO-SERIAL-A&ownership=unassigned", token_a)["rows"] == []
assert request(workspace + "?batch=DEMO-BATCH", token_a)["rows"] == []
header_check = "/api/cases/import-center/template-check?template=cgi&name=ccds-headers.csv"
header_data = "*个案序列号,逾期阶段\n".encode("utf-8")
request(header_check, payload=header_data, expected=401)
assert request(header_check, token_a, header_data) == {
    "matches": False, "expectedCount": 123, "receivedCount": 2, "column": 3, "expectedField": "佣金率",
}
for department_token in (token_a, token_b):
    full_cases = request(workspace, department_token)
    pending_cases = request(workspace + "?ownership=unassigned", department_token)
    stats = request("/api/cases/assignment-workspace", department_token)
    assert stats["total"] == full_cases["total"] and stats["pending"] == pending_cases["total"]
    assert all(row["assignee"] is None for row in pending_cases["rows"])
    for path, newest in (("/api/messages", -1), ("/api/files", 0)):
        all_recent = request(path, department_token)
        latest = request(path + "?limit=1", department_token)
        assert latest == ([all_recent[newest]] if all_recent else [])
        request(path + "?limit=0", department_token, expected=400)
        request(path + "?limit=101", department_token, expected=400)
        request(path + "?limit=4", expected=401)
    cases = request("/api/cases", department_token)
    assert request("/api/cases?limit=1", department_token) == cases[:1]
for path in ("/api/cases", "/api/files", "/api/messages"):
    request(path + "?q=%00", token_a, expected=400)
    request(path + "?q=demo&limit=10", expected=401)
request(workspace + "?sort=unexpected", token_a, expected=400)
request(workspace + "?size=0", token_a, expected=400)
request(workspace + "?page=2147483648", token_a, expected=400)

recovery = request("/api/performance?month=2026-10&sort=recovery", token_a)
weight = request("/api/performance?month=2026-10&sort=weight", token_a)
assert recovery["rows"][0]["agent"] == "DEMO-AGENT-1"
assert weight["rows"][0]["agent"] == "DEMO-AGENT-2"
assert recovery["totals"]["recoveredCents"] == 570000
assert recovery["currentPageRecoveryRate"] == "13.57%"
assert recovery["totals"]["weightScore"] == sum(row["weightScore"] for row in recovery["rows"])
assert weight["currentPageRecoveryRate"] == recovery["currentPageRecoveryRate"]
second_page = request("/api/performance?month=2026-10&sort=weight&page=2", token_a)
assert second_page["currentPageRecoveryRate"] is None and second_page["rows"] == []
assert [row["kind"] for row in recovery["imports"]] == ["委案", "还款"]
assert request("/api/performance?month=2026-10&sort=weight", token_b)["rows"][0]["agent"] == "DEMO-AGENT-3"
overview = "/api/performance/overview"
october_overview = "?month=2026-10&sort=recovery"
request(overview + october_overview, expected=401)
request(overview + "?month=2026-13&sort=recovery", token_a, expected=400)
request(overview + "?month=2026-10&sort=invalid", token_a, expected=400)
monthly = request(overview + october_overview, token_a)
assert [row["month"] for row in monthly["trend"]] == [f"2026-{m:02d}" for m in range(5, 11)]
assert monthly["trend"][-1] == {"month": "2026-10", "agentCount": 2, "principalCents": 4200000,
                                "recoveredCents": 570000, "commissionCents": 17000}
assert monthly["agents"] == ["DEMO-AGENT-1", "DEMO-AGENT-2"]
assert [row["agent"] for row in monthly["ranking"]] == ["DEMO-AGENT-1", "DEMO-AGENT-2"]
single_agent = request(overview + october_overview + "&agent=DEMO-AGENT-2", token_a)
assert single_agent["trend"][-1]["recoveredCents"] == 120000
assert single_agent["ranking"][0]["position"] == 2
assert request(overview + "?month=2026-10&sort=weight", token_a)["ranking"][0]["agent"] == "DEMO-AGENT-2"
other_department = request(overview + october_overview, token_b)
assert other_department["agents"] == ["DEMO-AGENT-3"]
assert other_department["trend"][-1]["recoveredCents"] == 125000
out_of_scope = request(overview + october_overview + "&agent=DEMO-AGENT-3", token_a)
assert out_of_scope["ranking"] == [] and all(row["agentCount"] == 0 for row in out_of_scope["trend"])
assert request("/api/performance?month=2026-10&sort=recovery&agent=DEMO-AGENT-3", token_a)["rows"] == []
drill = request("/api/performance?month=2026-10&sort=recovery&agent=DEMO-AGENT-2", token_a)
assert [row["agent"] for row in drill["rows"]] == ["DEMO-AGENT-2"]
assert drill["totals"]["recoveredCents"] == 120000
if "--write" in sys.argv:
    assert monthly["trend"][0]["agentCount"] == 0
    assert monthly["trend"][2]["agentCount"] == 1 and monthly["trend"][2]["recoveredCents"] == 0
    assert monthly["trend"][-2]["recoveredCents"] == 475000
print("通过：业绩总览月度汇总、回款趋势、排名筛选、明细联动与部门隔离")
rules = "/api/performance/rules"
weight_rules = rules + "?kind=weight"
request(weight_rules, expected=401)
request(rules + "?kind=unexpected", token_a, expected=400)
request(weight_rules + "&asOf=2026-02-30", token_a, expected=400)
access = request(weight_rules, token_a)
assert access["canManage"]
assert not request(weight_rules, token_a2)["canManage"]
assert not request(weight_rules, token_b)["canManage"]
settlements = "/api/performance/settlements"
settlement_month = "?month=2026-10"
payroll = settlements + "/payroll"
request(settlements + settlement_month, expected=401)
request(settlements + settlement_month, token_a2, expected=403)
request(settlements + settlement_month, token_b, expected=403)
request(settlements + "?month=2026-13", token_a, expected=400)
request(payroll + settlement_month, token_a2, expected=403)
request(payroll + settlement_month + "&q=DEMO-AGENT-1", token_a, expected=400)
assert request("/api/cases/imports/template", token_a).startswith(b"PK")
imports = "/api/cases/import-center"
jobs = imports + "/jobs"
request(jobs, expected=401)
assert isinstance(request(jobs, token_a)["items"], list)
request(jobs + "?status=unexpected", token_a, expected=400)
tasks = "/api/cases/assignment-tasks"
roster = "/api/cases/assignment-roster"
request(tasks, expected=401)
request("/api/cases/assignment-workspace", expected=401)
assert request(tasks + "/DEMO-TASK-2", token_a)["rows"][0]["assignee"] == "DEMO-AGENT-2"
request(tasks + "/DEMO-TASK-2", token_b, expected=404)
assert [person["code"] for person in request("/api/cases/assignment-workspace", token_b)["people"]] == ["DEMO-AGENT-3", "DEMO-AGENT-4"]

assert [row["key"] for row in request("/api/chat", token_a)] == ["department", "direct", "peer-E003", "system"]
assert [row["key"] for row in request("/api/chat", token_b)] == ["department", "peer-E001", "peer-E002", "system"]
assert request("/api/chat/direct", token_a)["rows"] is not None
request("/api/chat/direct", token_b, expected=404)
assert all(row["sender"] == "工作台" for row in request("/api/chat/system", token_a)["rows"])
directory = request("/api/directory", token_a)
assert directory["canManage"] and directory["canManagePairs"] and len(directory["people"]) >= 3
assert all(person["mask"] == 15 and person["policyProtected"] for person in directory["people"] if person["code"] != "E001")
assert not request("/api/directory", token_a2)["canManage"]

rule_audit = "/api/directory/rule-activity"
request(rule_audit, expected=401)
request(rule_audit, token_a2, expected=403)
request(rule_audit + "?view=latest", token_b, expected=403)
request(rule_audit + "?kind=unknown", token_a, expected=400)
request(rule_audit + "?before=-1", token_a, expected=400)



center = "/api/file-center"
assert isinstance(request(center + "?view=department", token_a), list)
assert isinstance(request(center + "?view=department", token_b), list)
smb = request(center + "/smb", token_a)
assert "configured" in smb and "items" in smb
if os.getenv("WB_TEST_SMB_FIXTURE"):
    assert smb["configured"] and smb["writable"]
    assert [entry["name"] for entry in smb["items"]] == ["probe.txt"]
    assert request(center + "/smb/content?path=probe.txt", token_a) == b"fixture smb-a"
    request(center + "/smb/content?path=outside-link/probe.txt", token_a, expected=404)
    request(center + "/smb/content?path=../smb-outside/probe.txt", token_a, expected=400)
    assert not request(center + "/smb", token_b)["configured"]
    request(center + "/smb/content?path=probe.txt", token_b, expected=404)
    smb_preview = center + "/smb/preview?path="
    assert request(smb_preview + "probe.txt", token_a)["text"] == "fixture smb-a"
    request(smb_preview + "probe.txt", token_b, expected=404)
    request(smb_preview + "../smb-outside/probe.txt", token_a, expected=400)
    if "--write" in sys.argv:
        request(center + "/smb?name=case-fixture&kind=folder", token_a, b"", 201)
        request(center + "/smb?path=case-fixture&name=uploaded.txt", token_a, b"new smb", 201)
        assert request(center + "/smb/content?path=case-fixture/uploaded.txt", token_a) == b"new smb"
        assert request(center + "/smb/activity?path=case-fixture/uploaded.txt", token_a)
        smb_audit = request(operations + "?module=files&action=smb_download&target=case-fixture%2Fuploaded.txt", token_a)["items"]
        assert smb_audit and smb_audit[0]["ip"] and smb_audit[0]["module"]["id"] == "files"
    print("通过：SMB 映射、目录隔离、越界阻断、文件收发与审计")
print("通过：页面入口、数据库健康、四模块鉴权、案件追溯、跨部门隔离、业绩双排序和分页合计")

if "--write" in sys.argv:
    sign_in = "/api/login"
    assert request(sign_in, token_a, {}, method="POST")["systemAdmin"]
    assert not request(sign_in, token_b, {}, method="POST")["auditReader"]
    assert request(sign_in, token_a2, {}, method="POST")["department"] == "team-a"
    cookie_a = sign_in_cookie(token_a)
    cookie_a2 = sign_in_cookie(token_a2)
    assert request("/api/me", extra_headers=cookie_a)["systemAdmin"]
    profile_path = "/api/me/profile"
    request(profile_path, expected=401)
    owner = request(profile_path, extra_headers=cookie_a)
    peer = request(profile_path + "?code=E001", extra_headers=cookie_a2)
    assert set(owner) == {"code", "name", "login", "department", "job", "extension", "roles"}
    assert (owner["code"], owner["name"], owner["department"], owner["job"], owner["extension"]) == (
        "E001", "演示员工 A1", "A 部门", "部门主管", "6101"
    )
    assert "系统管理员" in owner["roles"] and owner["login"] == ""
    assert peer == {
        "code": "E002", "name": "演示员工 A2", "login": "", "department": "A 部门",
        "job": "案件专员", "extension": "6102", "roles": ["普通员工"],
    }
    assert request("/api/cases/case-a/trace", extra_headers=cookie_a)["batch"]["sourceBatchCode"] == "DEMO-BATCH-A"
    request("/api/me", "invalid-pilot-code", expected=401, extra_headers=cookie_a)
    for path in ("/api/directory/presence", "/api/logout"):
        request(path, expected=403, extra_headers=cookie_a, method="POST")
        request(path, expected=403, extra_headers={**cookie_a, "Origin": "https://other.example"}, method="POST")
    request("/api/logout", extra_headers={**cookie_a, "Sec-Fetch-Site": "same-origin"}, method="POST")
    request("/api/me", expected=401, extra_headers=cookie_a)
    request(sign_in, "invalid-pilot-code", {}, 401, method="POST")
    request(sign_in, "another-invalid-pilot-code", {}, 401, method="POST")
    current = request(admin_users + "?q=E002&status=enabled", token_a)["items"][0]
    target = admin_users + "/E002"
    assign_roles = {"enabled": True, "roles": ["performanceRules"], "revision": current["revision"]}
    request(target, token_a, {**assign_roles, "reason": "X" * 201}, 400, method="PUT")
    request(target, token_a2, assign_roles, 403, method="PUT")
    request(admin_users + "/E003", token_a, assign_roles, 404, method="PUT")
    request(admin_users + "/E001", token_a, assign_roles, 409, method="PUT")
    request(target, token_a, {**assign_roles, "roles": ["audit"]}, 400, method="PUT")
    with ThreadPoolExecutor() as pool:
        updates = list(pool.map(lambda _: request(target, token_a, assign_roles, (200, 409), method="PUT"), range(2)))
    granted = next(row for row in updates if row.get("code") == "E002")
    assert granted["roles"] == ["performanceRules"] and granted["revision"] == current["revision"] + 1
    assert request(weight_rules, token_a2)["canManage"]
    assert request(weight_rules, extra_headers=cookie_a2)["canManage"]
    request(logins, token_a2, expected=403)
    request(settlements + settlement_month, token_a2, expected=403)
    reason = "=1+2"
    assert [item["code"] for item in request(admin_users + "?role=performanceRules", token_a)["items"]] == ["E001", "E002"]
    disabled = request(target, token_a, {**assign_roles, "enabled": False, "revision": granted["revision"], "reason": reason}, method="PUT")
    assert not disabled["enabled"]
    assert request(admin_users + "?status=disabled", token_a)["items"][0]["code"] == "E002"
    for path in ("/api/me", "/api/chat", "/api/cases/case-a/trace"):
        request(path, token_a2, expected=401)
        request(path, expected=401, extra_headers=cookie_a2)
    request(sign_in, token_a2, {}, 401, method="POST")
    failures = request(logins + "?result=failure&q=A2", token_a)["items"]
    assert failures[0]["outcome"] == "disabled" and failures[0]["actor"] == "演示员工 A2" and failures[0]["ip"]
    events = request(logins, token_a)["items"]
    assert any(event["outcome"] == "success" and event["actor"] == "演示员工 A1" for event in events)
    assert all(event["actor"] != "演示员工 B1" for event in events)
    anonymous = [event for event in events if event["outcome"] == "unknown"]
    assert anonymous and all(not event["actor"] and not event["ip"] for event in anonymous)
    assert len({event["createdAt"] for event in anonymous}) == len(anonymous)
    audit_items = request(operations + "?q=E002&result=success", token_a)["items"]
    assert audit_items[0]["action"] == "admin_account_changed" and audit_items[0]["actor"] == "演示员工 A1"
    assert audit_items[0]["details"] == {"before": {"enabled": True, "roles": ["performanceRules"]},
                                          "after": {"enabled": False, "roles": ["performanceRules"]}, "reason": reason}
    enhanced_query = "?module=admin&action=admin_account_changed&target=E002&actor=A1"
    changes = request(operations + enhanced_query, token_a)["items"]
    assert len(changes) == 2 and all(item["target"] == "E002" and item["module"]["id"] == "admin" for item in changes)
    assert request(operations + "?module=files&target=E002", token_a)["items"] == []
    assert request(operations + "/" + str(changes[0]["id"]), token_a) == changes[0]
    request(operations + "/" + str(changes[0]["id"]), token_b, expected=403)
    exports = request(operations + "/export" + enhanced_query, token_a, {}, method="POST")
    rows = list(csv.DictReader(io.StringIO(exports.decode("utf-8-sig"))))
    assert len(rows) == 2 and all(row["对象"] == "E002" for row in rows)
    assert rows[0]["变更说明"] == "'" + reason
    assert request(operations + "?action=admin_audit_export", token_a)["items"][0]["target"] == "操作日志 · 2 条"
    request(operations + "/export?page=2", token_a, {}, 400, method="POST")
    request(operations + "/export", expected=403, extra_headers={**sign_in_cookie(token_a), "Origin": "https://other.example"}, method="POST")
    login_detail = request(logins + "?result=disabled&actor=A2", token_a)["items"][0]
    assert request(logins + "/" + str(login_detail["id"]), token_a) == login_detail
    assert not request(logins + "?result=disabled&actor=B1", token_a)["items"]
    login_export = request(logins + "/export?result=disabled&actor=A2", token_a, {}, method="POST")
    assert list(csv.DictReader(io.StringIO(login_export.decode("utf-8-sig"))))[0]["结果"] == "账号停用"
    unknown_logins = request(logins + "?accountType=unknown&size=10", token_a)["items"]
    assert unknown_logins and all(event["outcome"] == "unknown" for event in unknown_logins)
    assert request(logins + "?accountType=unknown&result=disabled", token_a)["items"] == []
    for _ in range(15):
        request(sign_in, token_a, {}, method="POST")
    recent_audit = request(logins + "?size=10", token_a)
    assert recent_audit["hasNext"] and len(recent_audit["items"]) == 10
    request(sign_in, token_a, {}, method="POST")
    earlier_audit = request(logins + "?size=10&cursor=" + recent_audit["nextCursor"], token_a)
    assert earlier_audit["items"] and not {row["id"] for row in recent_audit["items"]} & {row["id"] for row in earlier_audit["items"]}
    print("通过：后端角色目录、账号权限筛选、审计详情、游标分页及 CSV 导出检查")
    restored = request(target, token_a, {"enabled": True, "roles": [], "revision": disabled["revision"]}, method="PUT")
    assert restored["enabled"] and not restored["roles"]
    case_role = {"enabled": True, "roles": ["caseAssignee"], "revision": restored["revision"]}
    request(target, token_a2, case_role, 403, method="PUT")
    granted_case = request(target, token_a, case_role, method="PUT")
    assert granted_case["roles"] == ["caseAssignee"]
    assert [item["code"] for item in request(admin_users + "?role=caseAssignee", token_a)["items"]] == ["E002"]
    request(target, token_a, {"enabled": True, "roles": [], "revision": granted_case["revision"]}, method="PUT")
    assert request("/api/me", token_a2)["department"] == "team-a"
    request("/api/me", expected=401, extra_headers=cookie_a2)
    print("通过：浏览器会话、案件追溯、同源控制、权限更新和会话撤销")
    assert not request(weight_rules, token_a2)["canManage"]
    print("通过：账号状态、实时权限、跨部门隔离、并发改动、操作审计和登录审计")
    now = date.fromisoformat(access["today"])
    scheduled = (now + timedelta(days=1)).isoformat()
    yesterday = (now - timedelta(days=1)).isoformat()
    rule_suffix = uuid.uuid4().hex[:8]
    rule_label = "验收权重-" + rule_suffix
    enabled = {"effectiveOn": now.isoformat(), "enabled": True, "settings": {"weight": 65}}
    weight_payload = {"kind": "weight", "name": rule_label, "principal": "验收委托方-" + rule_suffix,
                      "caseType": "信用卡", "placement": "一手", "placementSub": "B；A", "draft": enabled}
    request(rules, token_a2, weight_payload, 403)
    request(rules, token_a, {**weight_payload, "draft": {**enabled, "settings": {"weight": 101}}}, 400)
    weight_change = request(rules, token_a, weight_payload, 201)
    rule_url = rules + "/" + weight_change["id"]
    request(rules, token_a, {**weight_payload, "placementSub": "A;B"}, 409)
    private_draft = request(rule_url, token_a)
    assert private_draft["activeVersion"] == 0 and private_draft["rule"]["placementSub"] == "A;B"
    assert private_draft["versions"][0]["settings"] == {"weight": 65}
    request(rule_url, token_a2, expected=404)
    request(rule_url, token_b, expected=404)
    assert request(weight_rules + "&q=" + rule_suffix, token_a2)["items"] == []
    v1 = {"version": 1, "revision": 1}
    request(rule_url + "/publish", token_a2, v1, 403)
    request(rule_url + "/publish", token_a, v1)
    assert request(rule_url, token_a2)["activeVersion"] == 1
    request(rule_url + "/publish", token_a, v1, 409)
    paused = {"effectiveOn": scheduled, "enabled": False, "settings": {"weight": 72}, "version": 1, "revision": 0}
    with ThreadPoolExecutor() as pool:
        new_drafts = list(pool.map(lambda _: request(rule_url + "/draft", token_a, paused, (200, 409), method="PUT"), range(2)))
    assert sum(row.get("version") == 2 for row in new_drafts) == 1
    assert [row["version"] for row in request(rule_url, token_a2)["versions"]] == [1]
    revised = {**paused, "version": 2, "revision": 1, "settings": {"weight": 73}}
    request(rule_url + "/draft", token_a, revised, method="PUT")
    request(rule_url + "/draft", token_a, revised, 409, method="PUT")
    request(rule_url + "/publish", token_a, {"version": 2, "revision": 1}, 409)
    request(rule_url + "/publish", token_a, {"version": 2, "revision": 2})
    still_active = request(weight_rules + "&q=" + rule_suffix, token_a2)["items"][0]
    assert still_active["activeVersion"] == 1 and still_active["nextOn"] == scheduled and still_active["draftVersion"] == 0
    later = request(weight_rules + "&asOf=" + scheduled + "&q=" + rule_suffix, token_a2)["items"][0]
    assert later["activeVersion"] == 2 and not later["activeEnabled"]
    assert request(weight_rules + "&q=" + rule_suffix, token_b)["items"] == []
    history = request(rule_url + "?asOf=" + scheduled, token_a2)
    assert [row["settings"]["weight"] for row in history["versions"]] == [73, 65]
    assert request(rule_url + "?asOf=" + yesterday, token_a2)["activeVersion"] == 0
    overlapping = {**paused, "version": 2, "revision": 0}
    request(rule_url + "/draft", token_a, overlapping, method="PUT")
    request(rule_url + "/publish", token_a, {"version": 3, "revision": 1}, 409)
    request(rule_url + "/draft", token_a, {**overlapping, "version": 3, "revision": 1, "effectiveOn": yesterday}, method="PUT")
    request(rule_url + "/publish", token_a, {"version": 3, "revision": 2}, 400)
    commission = {"tierBy": "recoveryRate", "cycle": "quarterly", "capCents": 120000,
                  "tiers": [{"threshold": 0, "rateBps": 200}, {"threshold": 500, "rateBps": 350}],
                  "shares": [{"employee": "E001", "shareBps": 6500}, {"employee": "E002", "shareBps": 3500}]}
    def commission_request(config):
        return {"kind": "commission", "name": "验收佣金-" + rule_suffix, "principal": "验收委托方-" + rule_suffix,
                "draft": {**enabled, "settings": {"commission": config}}}
    assert [person["code"] for person in request(rules + "?kind=commission", token_a)["people"]] == ["E001", "E002"]
    request(rules, token_a, commission_request({**commission, "tiers": list(reversed(commission["tiers"]))}), 400)
    request(rules, token_a, commission_request({**commission, "shares": [{"employee": "E003", "shareBps": 10000}]}), 400)
    saved_commission = request(rules, token_a, commission_request(commission), 201)
    commission_url = rules + "/" + saved_commission["id"]
    request(commission_url + "/publish", token_a, v1)
    assert request(commission_url, token_a2)["versions"][0]["settings"]["commission"] == commission
    assert request(overview + october_overview, token_a) == monthly
    print("通过：权重与佣金规则、草稿权限、并发版本、日期生效、历史值及现有报表")
    request(settlements, token_b, {"month": "2026-10"}, 403)
    request(settlements, token_a, {"month": "2025-12"}, 409)
    assert "batch" not in request(settlements + "?month=2025-12", token_a)
    unbatched = request(settlements + settlement_month, token_a)
    assert unbatched["sourceCount"] == 2 and "batch" not in unbatched
    with ThreadPoolExecutor() as pool:
        created_batches = list(pool.map(
            lambda _: request(settlements, token_a, {"month": "2026-10"}, (201, 409)), range(2)))
    assert sum("id" in item for item in created_batches) == 1
    batch_id = next(item["id"] for item in created_batches if "id" in item)
    settlement = settlements + "/" + batch_id
    adjustment = settlement + "/adjustments"
    request(payroll + settlement_month, token_a, expected=409)
    filtered = request(settlements + settlement_month + "&q=AGENT-2", token_a)
    assert filtered["batch"]["id"] == batch_id and filtered["batch"]["revision"] == 1
    assert [item["agent"] for item in filtered["items"]] == ["DEMO-AGENT-2"]
    assert filtered["totals"]["lineCount"] == 2 and filtered["totals"]["commissionCents"] == 17000
    change = {"agent": "DEMO-AGENT-1", "deltaCents": -375, "reason": "演示差异核对", "revision": 1}
    request(adjustment, token_a2, change, 403)
    request(adjustment, token_a, {**change, "reason": ""}, 400)
    request(adjustment, token_a, {**change, "agent": "DEMO-AGENT-3"}, 404)
    with ThreadPoolExecutor() as pool:
        adjusted = list(pool.map(lambda _: request(adjustment, token_a, change, (201, 409)), range(2)))
    assert sum(item.get("revision") == 2 for item in adjusted) == 1
    reviewed = request(settlements + settlement_month, token_a)
    assert reviewed["totals"]["adjustmentCents"] == -375 and reviewed["totals"]["finalCents"] == 16625
    assert reviewed["items"][0]["finalCents"] == 12125
    changes = request(adjustment + "?agent=DEMO-AGENT-1", token_a)["items"]
    assert len(changes) == 1 and changes[0]["reason"] == "演示差异核对" and changes[0]["actor"] == "演示员工 A1"
    request(adjustment + "?agent=DEMO-AGENT-1", token_b, expected=403)
    request(settlement + "/lock", token_a, {"revision": 1}, 409)
    request(settlement + "/lock", token_a, {"revision": 2})
    request(settlement + "/lock", token_a, {"revision": 2}, 409)
    request(adjustment, token_a, {**change, "revision": 3}, 409)
    final = request(settlements + settlement_month, token_a)
    assert final["batch"]["lockedBy"] == "演示员工 A1" and final["batch"]["lockedAt"]
    assert final["totals"] == reviewed["totals"]
    assert request(adjustment + "?agent=DEMO-AGENT-1", token_a)["items"] == changes
    request(payroll + "?month=2025-12", token_a, expected=404)
    workbook = worksheet_values(request(payroll + settlement_month, token_a))
    assert workbook[0][4:8] == ["回收比例", "佣金快照金额", "调整合计", "试运行结算佣金"]
    assert [row[:2] for row in workbook[1:]] == [["2026-10", "DEMO-AGENT-1"], ["2026-10", "DEMO-AGENT-2"]]
    assert [float(workbook[1][index]) for index in range(4, 8)] == [0.15, 125, -3.75, 121.25]
    assert all(row[-1] == batch_id for row in workbook[1:])
    assert request(overview + october_overview, token_a) == monthly
    print("通过：佣金结算快照、差异调整、并发保护、锁定、权限与整月 XLSX 工资表")
    search_marker = "search%_" + uuid.uuid4().hex[:8]
    sample = "验收 " + search_marker
    message = request("/api/messages", token_a, {"body": sample}, 201)
    assert any(row["id"] == message["id"] for row in request("/api/messages", token_a2))
    assert all(row["body"] != sample for row in request("/api/messages", token_b))
    search_params = "?limit=1&q=" + quote(search_marker.upper())
    assert request("/api/messages" + search_params, token_a2) == [message]
    assert request("/api/messages" + search_params, token_b) == []
    department_hits = request("/api/chat/search" + search_params, token_a2)
    assert [(hit["id"], hit["thread"]) for hit in department_hits] == [(message["id"], "department")]
    assert request("/api/chat/search" + search_params, token_b) == []
    created = request("/api/files?name=" + quote(search_marker + ".txt"), token_a, sample.encode(), 201)
    assert request("/api/files/" + created["id"], token_a2) == sample.encode()
    request("/api/files/" + created["id"], token_b, expected=404)
    assert [row["id"] for row in request("/api/files" + search_params, token_a2)] == [created["id"]]
    assert request("/api/files" + search_params, token_b) == []
    template = request("/api/cases/imports/template", token_a)
    serial = "DEMO-SERIAL-CHECK-" + uuid.uuid4().hex[:8].upper()
    output = io.BytesIO()
    with ZipFile(io.BytesIO(template)) as source, ZipFile(output, "w", ZIP_DEFLATED) as target:
        for name in source.namelist():
            data = source.read(name)
            if name == "xl/sharedStrings.xml":
                data = data.replace(b"DEMO-SERIAL-IMPORT-1", serial.encode())
                data = data.replace(b"DEMO-CASE-IMPORT-1", serial.replace("SERIAL", "CASE").encode())
            target.writestr(name, data)
    book = output.getvalue()
    preview = request("/api/cases/imports/preview", token_a, book)
    assert len(preview) == 1 and preview[0]["serial"] == serial and not preview[0].get("error"), preview
    result = request("/api/cases/imports", token_a, book, 201)
    assert result["count"] == 1
    request("/api/cases/imports", token_a, book, 409)
    assert request(jobs + "?q=" + result["batch"], token_a)["items"][0]["succeeded"] == 1
    suffix = uuid.uuid4().hex[:8].upper()
    valid = "DEMO-VALID-" + suffix
    repeat = "DEMO-REPEATED-" + suffix
    corrected = "DEMO-CORRECTED-" + suffix
    csv = (
        "\ufeff序号,备注,原始号\n" + valid + ",保留,DEMO-SOURCE-1\n\n"
        + "不合规编号,忽略,DEMO-SOURCE-2\n" + repeat + ",,DEMO-SOURCE-3\n" + repeat + ",,DEMO-SOURCE-4\n"
    ).encode()
    name = "check-" + suffix + ".csv"
    inspect = request(imports + "/files?name=" + name, token_a, csv)
    assert inspect == {"headers": ["序号", "备注", "原始号"], "total": 4}
    request(imports + "/previews?name=" + name + "&idColumn=0&serialColumn=0", token_a, csv, 400)
    params = "?name=" + name + "&idColumn=2&serialColumn=0"
    draft = request(imports + "/previews" + params, token_a, csv, 201)
    job = jobs + "/" + draft["id"]
    assert draft["status"] == "ready" and [row["line"] for row in draft["rows"]] == [2, 4, 5, 6]
    assert [bool(row.get("error")) for row in draft["rows"]] == [False, True, True, True]
    assert draft["rows"][1]["serial"] == ""
    assert request("/api/cases?q=" + valid, token_a) == []
    assert request(jobs + "?q=" + name, token_a)["items"] == []
    request(job, token_a2, expected=404)
    request(job + "/commit", token_a2, b"", 403)
    current = request(admin_users + "?q=E002", token_a)["items"][0]
    with_import = request(admin_users + "/E002", token_a, {"enabled": True,
        "roles": ["caseImport"], "revision": current["revision"]}, method="PUT")
    request(job + "/commit", token_a2, b"", 404)
    request(admin_users + "/E002", token_a, {"enabled": True, "roles": current["roles"],
        "revision": with_import["revision"]}, method="PUT")
    request(job, token_b, expected=404)
    completed = request(job + "/commit", token_a, b"")
    assert completed["status"] == "partial" and completed["succeeded"] == 1 and completed["batchId"]
    assert request(job + "/commit", token_a, b"") == completed
    assert request("/api/cases?q=" + valid, token_a)[0]["batch"] == completed["batchId"]
    assert request(jobs + "?q=" + name + "&status=partial", token_a)["items"][0]["id"] == draft["id"]
    assert request(jobs + "?q=" + name, token_b)["items"] == []
    assert request(job, token_a2)["status"] == "partial"
    request(job + "/retry", token_a, {"rows": [{"line": 2, "sourceId": "DEMO-1", "serial": "DEMO-2"}]}, 409)
    correction = {"rows": [{"line": 4, "sourceId": "DEMO-SOURCE-2", "serial": corrected}]}
    retries = [request(job + "/retry", token_a, correction, 201) for _ in range(2)]
    assert all(row["rows"][0]["line"] == 4 and row["parentId"] == draft["id"] for row in retries)
    with ThreadPoolExecutor() as pool:
        retried = list(pool.map(lambda item: request(jobs + "/" + item["id"] + "/commit", token_a, b"", (200, 409)), retries))
    assert sorted(row.get("status", "conflict") for row in retried) == ["conflict", "success"]
    assert request(job, token_a)["rows"][1]["retryJobId"] in {row["id"] for row in retries}
    request(job + "/retry", token_a, correction, 409)
    assert len(request("/api/cases?q=" + corrected, token_a)) == 1
    race_params = "?name=race.xlsx&idColumn=0&serialColumn=1"
    race_book = fixture_workbook(template, [("原案件ID", "个案序列号"), ("DEMO-RACE-CASE", "DEMO-IMPORT-RACE-" + suffix)])
    race_drafts = [request(imports + "/previews" + race_params, token_a, race_book, 201) for _ in range(2)]
    with ThreadPoolExecutor() as pool:
        raced = list(pool.map(lambda item: request(jobs + "/" + item["id"] + "/commit", token_a, b""), race_drafts))
    assert sorted(row["status"] for row in raced) == ["failed", "success"]
    failed = next(row for row in raced if row["status"] == "failed")
    assert "已存在" in failed["rows"][0]["error"] and "batchId" not in failed
    print("通过：案件 XLSX/CSV 映射、只读预览、部门隔离、部分导入、失败重试和并发防重")

    case = request("/api/cases?q=" + serial, token_a)[0]
    assert case["batch"] == result["batch"]
    url = "/api/cases/" + case["id"]
    request(url + "/assignments", token_b, {"assignee": "DEMO-AGENT-3"}, 403)
    task = request(url + "/assignments", token_a, {"assignee": "DEMO-AGENT-2"}, 201)
    trace = request(url + "/trace", token_a)
    assert trace["case"]["currentAssignee"] == "DEMO-AGENT-2"
    assert trace["assignments"][0]["sourceTaskId"] == task["taskId"]
    request(url + "/assignments", token_a, {"assignee": "DEMO-AGENT-2"}, 409)
    imported = request(workspace + "?batch=" + result["batch"] + "&system=PILOT&assignee=DEMO-AGENT-2", token_a)
    assert imported["total"] == 1 and imported["rows"][0]["id"] == case["id"]
    assert "PILOT" in request(workspace + "/options", token_a)["systems"]
    assert "DEMO-AGENT-2" not in request(workspace + "/options", token_b)["assignees"]

    prefix = "DEMO-PAGE-" + uuid.uuid4().hex[:8].upper()
    for first, count in ((0, 60), (60, 41)):
        rows = [("原案件ID", "个案序列号")] + [
            (f"{prefix}-CASE-{i:03d}", f"{prefix}-SERIAL-{i:03d}") for i in range(first, first + count)
        ]
        assert request("/api/cases/imports", token_a, fixture_workbook(template, rows), 201)["count"] == count

    paged = workspace + "?q=" + prefix + "&size=48&sort=serial&direction=desc"
    first = request(paged, token_a)
    second = request(paged + "&page=2", token_a)
    last = request(paged + "&page=9999", token_a)
    assert all(page["total"] == 101 for page in (first, second, last))
    assert [len(page["rows"]) for page in (first, second, last)] == [48, 48, 5]
    assert last["page"] == 3
    all_rows = first["rows"] + second["rows"] + last["rows"]
    assert [row["serial"] for row in all_rows] == [f"{prefix}-SERIAL-{i:03d}" for i in range(100, -1, -1)]
    assert request(paged, token_b)["total"] == 0
    home_cases = request("/api/cases/assignment-workspace", token_a)
    home_pending = request(workspace + "?ownership=unassigned", token_a)
    assert home_cases["total"] >= 101 and home_pending["total"] >= 101 and len(home_pending["rows"]) == 12
    print("通过：案件高级筛选、来源和归属选项隔离、101 条案件的服务端排序与翻页")

    def item(row, assignee="DEMO-AGENT-1"):
        return {"caseId": row["id"], "assignee": assignee}

    def batch_payload(items, mode="batch"):
        return {"items": items, "mode": mode, "requestId": str(uuid.uuid4())}

    plan = batch_payload([item(row) for row in all_rows[:2]])
    preview = request(tasks + "/preview", token_a, plan)
    assert len(preview) == 2 and all(not row.get("error") for row in preview)
    result = request(tasks, token_a, plan, 201)
    assert result["total"] == 2
    assert request(tasks, token_a, {**plan, "items": list(reversed(plan["items"]))}, 201) == result
    request(tasks, token_a, {**plan, "items": [item(all_rows[2])]}, 409)
    request(tasks, token_a, batch_payload([item(all_rows[0]), item(all_rows[2])]), 409)
    request(tasks, token_a, batch_payload([item(all_rows[2]), {"caseId": "case-b", "assignee": "DEMO-AGENT-1"}]), 404)
    request(tasks, token_a, batch_payload([item(all_rows[2], "DEMO-AGENT-3")]), 400)
    request(tasks, token_a, batch_payload([item(all_rows[2]), item(all_rows[2])]), 400)
    trace_path = "/api/cases/" + all_rows[2]["id"] + "/trace"
    assert not request(trace_path, token_a)["assignments"]
    task_path = tasks + "/" + result["taskId"]
    request(task_path, token_b, expected=404)
    detail = request(task_path, token_a)
    assert detail["mode"] == "batch" and detail["actor"] == request("/api/me", token_a)["name"]
    assert len(detail["rows"]) == 2 and all(row["previous"] == "" for row in detail["rows"])
    reassigned = all_rows[0]["id"]
    request("/api/cases/" + reassigned + "/assignments", token_a, {"assignee": "DEMO-AGENT-2"}, 201)
    original = next(row for row in request(task_path, token_a)["rows"] if row["caseId"] == reassigned)
    assert original["previous"] == "" and original["assignee"] == "DEMO-AGENT-1" and original["current"] == "DEMO-AGENT-2"
    assert result["taskId"] in [row["id"] for row in request(tasks + "?q=" + all_rows[0]["serial"], token_a)["rows"]]

    roster_template = request(roster + "/template", token_a)
    headers = [("个案序列号", "员工编号")]
    duplicate = (all_rows[2]["serial"], "DEMO-AGENT-1")
    roster_invalid = fixture_workbook(roster_template, headers + [duplicate, duplicate, ("DEMO-SERIAL-B", "DEMO-AGENT-3")])
    invalid = request(roster + "/preview", token_a, roster_invalid)
    assert all(row.get("error") for row in invalid) and invalid[0]["line"] == 2
    roster_valid = fixture_workbook(roster_template, headers + [
        (all_rows[2]["serial"], "DEMO-AGENT-1"), (all_rows[3]["serial"], "DEMO-AGENT-2")
    ])
    preview = request(roster + "/preview", token_a, roster_valid)
    assert len(preview) == 2 and all(not row.get("error") for row in preview)
    planned = [{"caseId": row["caseId"], "assignee": row["assignee"]} for row in preview]
    uploaded = request(tasks, token_a, batch_payload(planned, "roster"), 201)
    assert request(tasks + "/" + uploaded["taskId"], token_a)["mode"] == "roster"

    plans = [batch_payload([item(all_rows[4], agent)]) for agent in ("DEMO-AGENT-1", "DEMO-AGENT-2")]
    with ThreadPoolExecutor(max_workers=2) as pool:
        outcomes = list(pool.map(lambda variant: request(tasks, token_a, variant, (201, 409)), plans))
    assert sum("taskId" in row for row in outcomes) == 1
    race_trace = request("/api/cases/" + all_rows[4]["id"] + "/trace", token_a)
    assert len(race_trace["assignments"]) == 1
    print("通过：批量及名单分案预览、同单重试、并发互斥、整批回滚、分案任务和历史归属核对")


    boundary = "verify-" + uuid.uuid4().hex
    private = "私聊隔离验收 " + uuid.uuid4().hex
    payload = (
        f"--{boundary}\r\nContent-Disposition: form-data; name=\"body\"\r\n\r\n{private}\r\n"
        f"--{boundary}\r\nContent-Disposition: form-data; name=\"mention\"\r\n\r\n演示员工 A2\r\n"
        f"--{boundary}\r\nContent-Disposition: form-data; name=\"file\"; filename=\"test.txt\"\r\n"
        f"Content-Type: text/plain\r\n\r\nprivate file\r\n--{boundary}--\r\n"
    ).encode()
    form_headers = {"Content-Type": "multipart/form-data; boundary=" + boundary}
    chat = request("/api/chat/direct", token_a, payload, 201, form_headers)
    attachment = "/api/chat/direct/attachments/" + str(chat["id"])
    request(attachment, token_b, expected=404)
    request("/api/chat/department/attachments/" + str(chat["id"]), token_a, expected=404)
    assert request(attachment, token_a2) == b"private file"
    assert all(row["body"] != private for row in request("/api/messages", token_a))
    assert request("/api/messages?q=" + quote(private), token_a) == []
    get_chat = Request(base + "/api/chat/direct", headers={"Authorization": "Bearer " + token_a})
    with urlopen(get_chat, timeout=6) as response:
        conditional = {"If-None-Match": response.headers["ETag"]}
        assert response.headers["Cache-Control"] == "no-store"
    assert request("/api/chat/direct", token_a, expected=304, extra_headers=conditional) == b""
    request("/api/chat/direct", token_b, expected=404, extra_headers=conditional)
    summary = next(row for row in request("/api/chat", token_a2) if row["key"] == "direct")
    assert summary["mentions"] > 0 and summary["unread"] > 0
    notifications = "/api/notifications"
    request(notifications, expected=401)
    request(notifications + "?category=all", expected=401)
    request(notifications + "?category=unknown", token_a, expected=400)
    request(notifications + "?category=all&before=invalid", token_a, expected=400)

    def notification_thread(token, key):
        return next((row for row in request(notifications, token)["threads"] if row["key"] == key), None)

    def notification_message(token, message_id):
        return next((row for row in request(notifications, token)["items"]
                     if row.get("messageId") == str(message_id)), None)

    def set_notification_mode(token, thread, mode, **options):
        return request("/api/chat/" + thread + "/notification-mode", token, {"mode": mode, **options}, method="PUT")

    initial_prefs = {"banner": True, "desktop": False, "sound": False, "quietStart": "", "quietEnd": ""}
    assert request(notifications, token_a2)["preferences"] == initial_prefs
    custom_prefs = {**initial_prefs, "banner": False, "sound": True, "quietStart": "22:00", "quietEnd": "08:00"}
    prefs_path = notifications + "/preferences"
    request(prefs_path, token_a2, {**custom_prefs, "quietEnd": "22:00"}, expected=400, method="PUT")
    request(prefs_path, token_a2, {**custom_prefs, "quietStart": "9:00"}, expected=400, method="PUT")
    assert request(prefs_path, token_a2, custom_prefs, method="PUT") == custom_prefs
    assert request(notifications, extra_headers=sign_in_cookie(token_a2))["preferences"] == custom_prefs
    assert request(notifications, token_a)["preferences"] == initial_prefs
    request(prefs_path, token_a2, initial_prefs, method="PUT")

    assert notification_thread(token_a2, "direct")["mode"] == "all"
    assert notification_thread(token_a2, "department")["mode"] == "mentions"
    assert notification_message(token_a2, chat["id"])["category"] == "mention"
    assert notification_message(token_a, chat["id"]) is None
    assert notification_message(token_b, chat["id"]) is None
    request("/api/chat/department/notification-mode", token_a, {"mode": "invalid"}, expected=400, method="PUT")
    request("/api/chat/direct/notification-mode", token_b, {"mode": "all"}, expected=404, method="PUT")
    set_notification_mode(token_a2, "direct", "mute")
    assert notification_message(token_a2, chat["id"]) is None
    muted_thread = notification_thread(token_a2, "direct")
    assert muted_thread["mode"] == "mute" and muted_thread["unread"] >= 1 and muted_thread["mentions"] >= 1
    assert notification_thread(token_a, "direct")["mode"] == "all"
    set_notification_mode(token_a2, "direct", "mentions")
    set_notification_mode(token_a2, "direct", "mute", legacy=True)
    assert notification_thread(token_a2, "direct")["mode"] == "mentions"
    assert notification_message(token_a2, chat["id"])["category"] == "mention"
    set_notification_mode(token_a2, "direct", "all")
    request("/api/chat/direct/read", token_a2, {"through": chat["id"]})
    assert notification_message(token_a2, chat["id"]) is None
    after_read = request("/api/chat/direct", token_a, extra_headers=conditional)
    assert next(row for row in after_read["rows"] if row["id"] == chat["id"])["readBy"] == 1
    request("/api/chat/system", token_a, payload, 403, form_headers)
    def post_chat(path, token, content, expected=201, reply_to=None, request_key=None, mention=None):
        form = f"--{boundary}\r\nContent-Disposition: form-data; name=\"body\"\r\n\r\n{content}\r\n"
        if reply_to is not None:
            form += f"--{boundary}\r\nContent-Disposition: form-data; name=\"replyTo\"\r\n\r\n{reply_to}\r\n"
        if mention is not None:
            form += f"--{boundary}\r\nContent-Disposition: form-data; name=\"mention\"\r\n\r\n{mention}\r\n"
        headers = form_headers if request_key is None else {**form_headers, "Idempotency-Key": request_key}
        return request(path, token, (form + f"--{boundary}--\r\n").encode(), expected, headers)

    post_chat("/api/chat/direct", token_a2, "员工可主动联系管理员")
    post_chat("/api/chat/direct", token_a2, "引用不存在", 400, 99999999)
    inbound = post_chat("/api/chat/direct", token_a2, "回复管理员", reply_to=chat["id"])
    assert inbound["replyTo"] == chat["id"]
    pair = "/api/directory/communication-pair"
    staff = {"from": "E002", "to": "E003"}
    staff_query = pair + "?from=E002&to=E003"
    admin_query = pair + "?from=E003&to=E001"
    request(staff_query, expected=401)
    request(staff_query, token_a2, expected=403)
    request(pair, token_a2, {**staff, "mask": 0}, expected=403, method="PUT")
    request(pair, token_a, {"from": "E002", "to": "E002", "mask": 0}, expected=400, method="PUT")
    request(pair, token_a, {"from": "E002", "to": "unknown", "mask": 0}, expected=400, method="PUT")
    request(pair, token_a, {**staff, "mask": 16}, expected=400, method="PUT")
    request("/api/directory/people/permissions", token_a, {"targets": ["E002"], "mask": 0}, expected=403, method="PUT")
    request(pair, token_a, {"from": "E003", "to": "E001", "mask": 0}, expected=403, method="PUT")
    assert request(admin_query, token_a) == {"mask": 15, "policySource": "系统管理员", "overridden": False, "protected": True}
    assert request(staff_query, token_a) == {"mask": 15, "policySource": "默认双向", "overridden": False, "protected": False}
    cross = post_chat("/api/chat/peer-E003", token_a2, "跨部门默认双向 甲")
    post_chat("/api/chat/peer-E002", token_b, "跨部门默认双向 乙")
    assert not any(row["id"] == cross["id"] for row in request("/api/chat/peer-E003", token_a)["rows"])
    cross_rule = {"kind": "specified", "enabled": True, "mask": 11, "from": "team-a", "to": "team-b"}
    request("/api/directory/rules/specified", token_a2, cross_rule, 403, method="PUT")
    request("/api/directory/rules/specified", token_b, expected=403, method="DELETE")
    request("/api/directory/rules/specified", token_a, cross_rule, method="PUT")
    assert request(staff_query, token_a)["policySource"] == "指定部门通信"
    post_chat("/api/chat/peer-E002", token_b, "跨部门只允许回复", reply_to=cross["id"])
    post_chat("/api/chat/peer-E002", token_b, "跨部门发起被拒绝", 403)
    admin_message = post_chat("/api/chat/peer-E003", token_a, "管理员跨部门发起")
    post_chat("/api/chat/peer-E001", token_b, "跨部门主动联系管理员")
    request(pair, token_a, {**staff, "mask": 0}, method="PUT")
    assert request(staff_query, token_a)["mask"] == 0
    post_chat("/api/chat/peer-E002", token_b, "人员禁止回复", 403, cross["id"])
    post_chat("/api/chat/peer-E001", token_b, "管理员回复权不受限制", reply_to=admin_message["id"])
    request(pair, token_a, {"from": "E003", "to": "E002", "mask": 11}, method="PUT")
    assert request(staff_query, token_a)["mask"] == 14
    assert request(pair + "?from=E003&to=E002", token_a)["mask"] == 11
    post_chat("/api/chat/peer-E002", token_b, "按反向人员设置主动发起")
    post_chat("/api/chat/peer-E003", token_a2, "按反向人员设置拒绝发起", 403)
    request(pair, token_a, {**staff, "mask": 15}, method="PUT")
    assert request(staff_query, token_a) == {"mask": 15, "policySource": "人员设置", "overridden": True, "protected": False}
    post_chat("/api/chat/peer-E002", token_b, "解除限制后主动发起")
    request(pair, token_a, {**staff, "inherit": True}, method="PUT")
    assert request(staff_query, token_a) == {"mask": 11, "policySource": "指定部门通信", "overridden": False, "protected": False}
    post_chat("/api/chat/peer-E002", token_b, "恢复默认后重新按规则判定", 403)
    request("/api/directory/rules/specified", token_a, method="DELETE")
    post_chat("/api/chat/peer-E002", token_b, "规则删除后恢复双向")
    request("/api/directory/rules/specified", token_a, {**cross_rule, "enabled": False, "mask": 3}, method="PUT")
    for action in ("communication_pair_save", "communication_pair_reset"):
        events = request(operations + "?module=communication&action=" + action, token_a)["items"]
        assert any("E002" in row["target"] and "E003" in row["target"] for row in events)
    rule_events = request(rule_audit + "?kind=specified", token_a)["items"]
    assert [row["action"] for row in rule_events[:3]] == [
        "communication_rule_save", "communication_rule_delete", "communication_rule_save"]
    assert all(row["kind"] == "specified" and row["actor"] == "演示员工 A1" and row["createdAt"] for row in rule_events)
    assert next(row for row in request(rule_audit + "?view=latest", token_a)["items"] if row["kind"] == "specified") == rule_events[0]
    assert [row["id"] for row in request(rule_audit + "?kind=specified&before=" + str(rule_events[0]["id"]), token_a)["items"]] == [
        row["id"] for row in rule_events[1:]]
    print("通过：跨部门默认双向、系统管理员优先、两人权限、恢复默认与审计")

    request_key = str(uuid.uuid4())
    content = "发送幂等验收 " + request_key
    with ThreadPoolExecutor(max_workers=2) as pool:
        a, b = pool.map(lambda _: post_chat("/api/chat/department", token_a, content, (200, 201), request_key=request_key), range(2))
    assert a == b
    assert post_chat("/api/chat/department", token_a, content, 200, request_key=request_key) == a
    post_chat("/api/chat/department", token_a, content + " 不同正文", 409, request_key=request_key)
    other_sender = post_chat("/api/chat/department", token_a2, content, request_key=request_key)
    other_thread = post_chat("/api/chat/direct", token_a, content, request_key=request_key)
    assert len({a["id"], other_sender["id"], other_thread["id"]}) == 3
    assert [row["id"] for row in request("/api/chat/department/history?q=" + quote(content), token_a)["rows"]].count(a["id"]) == 1
    print("通过：聊天发送并发重试去重、内容冲突和账号会话范围隔离")

    policy_path = "/api/directory/people/chat-access"
    group_path = "/api/chat/groups"
    default_access = {"preview": True, "download": True, "watermark": False, "createGroup": False}
    restricted = {**default_access, "download": False, "watermark": True}
    assert request("/api/chat/access", token_a2) == default_access
    group = {"title": "权限验收群", "members": ["E002"]}
    request(group_path, token_a, group, 403)
    request("/api/chat/group-candidates", token_a, expected=403)
    request(policy_path, token_a2, {"target": "E002", **restricted}, 403, method="PUT")
    request(policy_path, token_a, {"target": "E003", **restricted}, 400, method="PUT")
    request(policy_path, token_a, {"target": "E002", **restricted}, method="PUT")
    assert request("/api/chat/access", token_a2) == restricted
    request(attachment, token_a2, expected=403)
    request(attachment + "/preview?page=1", token_a2, expected=415)
    png = base64.b64decode("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4//8/AAX+Av4N70a4AAAAAElFTkSuQmCC")
    image_form = (f"--{boundary}\r\nContent-Disposition: form-data; name=\"file\"; filename=\"image.png\"\r\n\r\n".encode()
                  + png + f"\r\n--{boundary}--\r\n".encode())
    request(policy_path, token_a, {"target": "E001", **default_access, "createGroup": True}, method="PUT")
    assert [person["code"] for person in request("/api/chat/group-candidates", token_a)] == ["E002"]
    request(group_path, token_a, {**group, "members": ["E002", "E003"]}, 400)
    created_group = request(group_path, token_a, group, 201)["key"]
    group_thread = "/api/chat/" + created_group
    assert any(row["key"] == created_group for row in request("/api/chat", token_a2))
    assert all(row["key"] != created_group for row in request("/api/chat", token_b))
    pin_path = group_thread + "/pin"
    request(pin_path, payload={"pinned": True}, expected=401, method="PUT")
    request(pin_path, token_a2, {}, expected=400, method="PUT")
    request(pin_path, token_b, {"pinned": True}, expected=404, method="PUT")
    assert request(pin_path, token_a2, {"pinned": True}, method="PUT") == {"pinned": True}
    pinned = next(row for row in request("/api/chat", token_a2) if row["key"] == created_group)["pinnedAt"]
    request(pin_path, token_a2, {"pinned": True}, method="PUT")
    assert next(row for row in request("/api/chat", extra_headers=sign_in_cookie(token_a2))
                if row["key"] == created_group)["pinnedAt"] == pinned
    assert "pinnedAt" not in next(row for row in request("/api/chat", token_a) if row["key"] == created_group)
    request(pin_path, token_a2, {"pinned": False}, method="PUT")
    assert "pinnedAt" not in next(row for row in request("/api/chat", token_a2) if row["key"] == created_group)
    print("通过：会话置顶按账号隔离、跨会话持久化、重复提交和权限校验")

    request(group_thread, token_b, expected=404)
    post_chat(group_thread, token_b, "非群成员不可发言", 404)
    group_message = request(group_thread, token_a, image_form, 201, form_headers)
    group_file = group_thread + "/attachments/" + str(group_message["id"])
    request(group_file, token_a2, expected=403)
    assert request(group_file + "/preview", token_a2) == {"pages": 1, "watermark": True}
    watermarked = request(group_file + "/preview?page=1", token_a2)
    assert watermarked.startswith(b"\xff\xd8") and len(watermarked) > 2000
    assert request(group_file, token_a) == png
    assert request(group_file + "/preview?page=1", token_a) != watermarked
    request(group_file + "/preview?page=1", token_b, expected=404)
    assert all(row["id"] != group_message["id"] for row in request("/api/messages", token_a))
    request(policy_path, token_a, {"target": "E002", **default_access, "preview": False}, method="PUT")
    request(group_file + "/preview?page=1", token_a2, expected=403)
    assert request(group_file, token_a2) == png
    request(policy_path, token_a, {"target": "E002", **default_access}, method="PUT")
    request(policy_path, token_a, {"target": "E001", **default_access}, method="PUT")
    post_chat(group_thread, token_a, "已有群继续可用")
    assert any(row["action"] == "chat_attachment_preview" for row in request(operations + "?q=chat_attachment_preview", token_a)["items"])
    print("通过：聊天附件预览与原件下载分离、渲染水印、群聊权限与成员隔离")

    request(policy_path, token_a, {"target": "E001", **default_access, "createGroup": True}, method="PUT")
    notification_group_key = request(group_path, token_a, {**group, "title": "通知验收群"}, 201)["key"]
    notification_group_path = "/api/chat/" + notification_group_key
    request(policy_path, token_a, {"target": "E001", **default_access}, method="PUT")
    plain_group = post_chat(notification_group_path, token_a, "群内普通消息提醒验收")
    mention_group = post_chat(notification_group_path, token_a, "群内提及提醒验收", mention="演示员工 A2")
    assert notification_message(token_a2, plain_group["id"]) is None
    assert notification_message(token_a2, mention_group["id"])["category"] == "mention"
    assert notification_thread(token_b, notification_group_key) is None
    set_notification_mode(token_a2, notification_group_key, "all")
    assert notification_message(token_a2, plain_group["id"])["category"] == "group"

    group_announcement = notification_group_path + "/notification-announcement"
    group_management = notification_group_path + "/group-management"
    def current_group_announcement(token):
        return next((row for row in request(notifications, token)["items"]
                     if row["category"] == "group-announcement" and row["thread"] == notification_group_key), None)

    request(group_management, token_a, {"announcement": "群公告通知验收"}, method="PUT")
    first = current_group_announcement(token_a2)
    assert first["preview"] == "群公告通知验收"
    assert current_group_announcement(token_b) is None
    request(group_announcement, token_b, {"revision": first["createdAt"]}, expected=404, method="PUT")
    set_notification_mode(token_a2, notification_group_key, "mute")
    assert current_group_announcement(token_a2) is None
    set_notification_mode(token_a2, notification_group_key, "mentions")
    assert current_group_announcement(token_a2)["key"] == first["key"]
    request(group_management, token_a, {"announcement": "已更新的群公告"}, method="PUT")
    request(group_announcement, token_a2, {"revision": first["createdAt"]}, expected=409, method="PUT")
    revised = current_group_announcement(token_a2)
    assert revised["key"] != first["key"] and revised["preview"] == "已更新的群公告"
    request(group_announcement, token_a2, {"revision": revised["createdAt"]}, method="PUT")
    assert current_group_announcement(token_a2) is None

    members = group_management + "/members"
    request(members, token_a, {"action": "remove", "members": ["E002"]})
    request(group_management, token_a, {"announcement": "重新入群前的群公告"}, method="PUT")
    request(members, token_a, {"action": "invite", "members": ["E002"]})
    assert current_group_announcement(token_a2) is None
    assert notification_message(token_a2, mention_group["id"]) is None
    request(group_management, token_a, {"announcement": "重新入群后的群公告"}, method="PUT")
    assert current_group_announcement(token_a2)["preview"] == "重新入群后的群公告"
    print("通过：两账号提醒偏好持久化和隔离、私聊与群聊三档提醒、静音保留未读、群公告与重新入群可见范围")

    set_notification_mode(token_a2, notification_group_key, "all")
    baseline = request(notifications, token_a2)["pendingTotal"]
    new_group_ids = [str(post_chat(notification_group_path, token_a, f"通知分页验收 {index:02d}")["id"])
                     for index in range(15)]
    snapshot = request(notifications, token_a2)
    assert snapshot["pendingTotal"] == baseline + 15
    assert sum(row.get("messageId") in new_group_ids for row in snapshot["items"]) == 8
    group_page = notifications + "?category=group"
    first_page = request(group_page, token_a2)
    assert len(first_page["items"]) == 12 and first_page["nextCursor"]
    second_page = request(group_page + "&before=" + quote(first_page["nextCursor"]), token_a2)
    page_ids = [row["messageId"] for row in first_page["items"] + second_page["items"]]
    assert len(page_ids) == len(set(page_ids)) and page_ids[:15] == list(reversed(new_group_ids))
    assert not request(group_page, token_b)["items"]
    assert request(notifications, token_a2)["pendingTotal"] == baseline + 15
    set_notification_mode(token_a2, notification_group_key, "mute")
    assert request(notifications, token_a2)["pendingTotal"] == baseline - 1
    assert not any(row.get("thread") == notification_group_key for row in request(group_page, token_a2)["items"])
    assert notification_thread(token_a2, notification_group_key)["unread"] == 15
    set_notification_mode(token_a2, notification_group_key, "mentions")
    print("通过：通知角标总数、分类分页、读取列表保留未读及静音隔离")

    old_body = "旧消息定位验收 %_ " + "历史分案材料已归档，交接清单与审核结果已复核。 " * 8 + "完整历史命中"
    old_message = post_chat(group_thread, token_a, old_body)
    for index in range(55):
        post_chat(group_thread, token_a, f"历史分页验收 {index:02d}")
    assert old_message["id"] not in {row["id"] for row in request(group_thread, token_a)["rows"]}
    history = group_thread + "/history"
    search = request(history + "?q=" + quote("完整历史命中"), token_a2)
    assert len(search["rows"]) == 1 and search["rows"][0]["id"] == old_message["id"]
    assert "完整历史命中" in search["rows"][0]["snippet"] and search["nextBefore"] is None
    shanghai = timezone(timedelta(hours=8))
    sent_on = datetime.fromisoformat(search["rows"][0]["createdAt"]).astimezone(shanghai).date()
    sender = quote(search["rows"][0]["sender"])
    filtered_history = history + "?q=" + quote("完整历史命中") + "&sender=" + sender
    assert request(filtered_history + f"&from={sent_on}&to={sent_on}", token_a2) == search
    assert request(filtered_history + f"&from={sent_on + timedelta(days=1)}", token_a2)["rows"] == []
    assert request(history + "?sender=" + quote("不存在的发送人"), token_a2)["rows"] == []
    request(history + "?from=2026-11-28&to=2026-11-27", token_a2, expected=400)
    request(filtered_history, token_b, expected=404)
    across = "/api/chat/search?q=" + quote("完整历史命中")
    matches = request(across, token_a2)
    assert [(hit["id"], hit["thread"]) for hit in matches] == [(old_message["id"], created_group)]
    assert request(across, token_b) == []
    request(across, expected=401)
    direct_files = request("/api/chat/search?q=test.txt", token_a2)
    assert any(hit["id"] == chat["id"] and hit["thread"] == "direct" for hit in direct_files)
    assert request("/api/chat/search?q=test.txt", token_b) == []
    assert [row["id"] for row in request(history + "?q=%25_", token_a2)["rows"]] == [old_message["id"]]
    first = request(history, token_a2)
    second = request(history + "?before=" + str(first["nextBefore"]), token_a2)
    third = request(history + "?before=" + str(second["nextBefore"]), token_a2)
    ids = [row["id"] for page in (first, second, third) for row in page["rows"]]
    assert ids == sorted(set(ids), reverse=True) and len(ids) == 58 and third["nextBefore"] is None
    images = request(history + "?view=files&type=image&q=IMAGE", token_a2)["rows"]
    assert len(images) == 1 and images[0]["id"] == group_message["id"] and images[0]["fileKind"] == "image"
    assert request(history + "?view=files&type=pdf", token_a2)["rows"] == []
    text_files = request("/api/chat/direct/history?view=files&type=document", token_a2)["rows"]
    assert any(row["id"] == chat["id"] and row["fileName"] == "test.txt" for row in text_files)
    context_path = group_thread + "/context?message=" + str(old_message["id"])
    neighbors = request(context_path, token_a2)["rows"]
    assert len(neighbors) == 27 and neighbors[0]["id"] == group_message["id"] and neighbors[2]["id"] == old_message["id"]
    assert neighbors[2]["body"] == old_body and neighbors[3]["body"] == "历史分页验收 00"
    request(history, token_b, expected=404)
    request(context_path, token_b, expected=404)
    request(group_thread + "/context?message=" + str(chat["id"]), token_a, expected=404)
    request("/api/chat/system/context?message=" + str(old_message["id"]), token_a, expected=404)
    request(history + "?before=-1", token_a, expected=400)
    request(history + "?view=files&type=unknown", token_a, expected=400)
    print("通过：完整聊天历史、查询分页、文件类型、原消息上下文与会话隔离")

    print("通过：私聊附件隔离、@ 提醒、未读与已读回执、系统通知只读")
    print("通过：部门消息收发、共享文件字节一致、XLSX 预览提交去重、分案写入和审计链")

    folder = request(center + "/folders", token_a, {"view":"department","parent":"","name":"验证目录"}, 201)["id"]
    subfolder = request(center + "/folders", token_a, {"view":"department","parent":folder,"name":"验证子目录"}, 201)["id"]
    cent_file = request(center + "/upload?view=department&parent=" + folder + "&name=case-center.txt", token_a, b"file center", 201)["id"]
    request(center + "/upload?view=department&parent=" + folder + "&name=case-center.txt", token_a, b"duplicate", 409)
    request(center + "?view=department&parent=" + folder, token_b, expected=404)
    assert request(center + "/" + cent_file + "/content", token_a2) == b"file center"
    file_detail = center + "/" + cent_file
    assert request(file_detail, token_a)["file"]["canMove"]
    assert not request(file_detail, token_a2)["file"]["canMove"]
    targets = request(center + "?view=department&parent=" + folder + "&page=1&size=20&sort=name&direction=asc", token_a2)["items"]
    shared_target = next(row for row in targets if row["id"] == subfolder)
    assert shared_target["canReceive"] and not shared_target["canManage"]
    read_only = request(center + "/folders", token_a, {
        "view": "department", "parent": "", "name": "移动权限验收"
    }, 201)["id"]
    set_file_permissions(center + "/" + read_only, token_a, {
        "inherit": False, "download": True, "print": True, "watermark": False,
        "grants": [{"type": "person", "subject": "E002", "level": "read"}]
    })
    assert request(center + "/" + read_only, token_a)["file"]["canReceive"]
    assert not request(center + "/" + read_only, token_a2)["file"]["canReceive"]
    peer_file = request(center + "/upload?view=department&name=move-permissions.txt", token_a2, b"move", 201)["id"]
    assert request(center + "/" + peer_file, token_a2)["file"]["canMove"]
    request(center + "/actions", token_a2, {"action": "move", "ids": [peer_file], "parent": read_only}, 403)
    assert request(center + "/" + peer_file, token_a2)["file"]["parent"] == ""
    print("通过：文件移动来源与目标权限匹配，共享目录可写及只读目标拒绝")

    request(center + "/" + cent_file + "/content", token_b, expected=404)
    def preview_fixture(name, data):
        return center + "/" + request(
            center + "/upload?view=department&parent=" + folder + "&name=" + quote(name), token_a, data, 201
        )["id"]

    csv_data = ('名称,摘要,来源\r\n甲,"有逗号,有换行\r\n和""双引号""",渠道\r\n乙,简表\r\n').encode("utf-8-sig")
    csv_file = preview_fixture("preview.csv", csv_data)
    expected_rows = [["名称", "摘要", "来源"], ["甲", '有逗号,有换行\n和"双引号"', "渠道"], ["乙", "简表"]]
    request(csv_file + "/preview", expected=401)
    request(csv_file + "/preview", token_b, expected=404)
    preview = request(csv_file + "/preview", token_a)
    assert preview == {"format": "csv", "rows": expected_rows, "columns": 3, "truncated": False, "canDownload": True}
    assert request(csv_file + "/content", token_a) == csv_data
    permission = {"inherit": False, "download": False, "print": False, "watermark": False,
                  "grants": [{"type": "person", "subject": "E002", "level": "read"}]}
    set_file_permissions(csv_file, token_a, permission)
    preview = request(csv_file + "/preview", token_a2)
    assert not preview["canDownload"] and preview["rows"] == expected_rows
    request(csv_file + "/content", token_a2, expected=403)
    assert any(event["action"] == "file_view" for event in request(csv_file, token_a)["activity"])
    set_file_permissions(csv_file, token_a, {**permission, "grants": []})
    request(csv_file + "/preview", token_a2, expected=404)

    tsv_file = preview_fixture("preview.tsv", "部门\t城市\n财务\t重庆\n".encode("gb18030"))
    assert request(tsv_file + "/preview", token_a)["rows"] == [["部门", "城市"], ["财务", "重庆"]]
    broken_file = preview_fixture("broken.csv", b'id,value\n1,un"escaped\n')
    broken = request(broken_file + "/preview", token_a)
    assert broken["malformed"] and broken["format"] == "text" and 'un"escaped' in broken["text"]
    large_file = preview_fixture("large.csv", b'id,value\n1,complete\n2,"' + b"x" * (520 * 1024) + b'"\n')
    large = request(large_file + "/preview", token_a)
    assert large["truncated"] and large["rows"] == [["id", "value"], ["1", "complete"]]
    assert request(center + "/" + cent_file + "/preview", token_a)["text"] == "file center"
    watermarked_folder = request(center + "/folders", token_a, {
        "view": "department", "parent": folder, "name": "水印范围验收"
    }, 201)["id"]
    protected_file = request(
        center + "/upload?view=department&parent=" + watermarked_folder + "&name=protected.csv", token_a, b"id\n1", 201
    )["id"]
    set_file_permissions(center + "/" + watermarked_folder, token_a, {
        **permission, "watermark": True
    })
    # Folder policies watermark PDFs only; their download restriction applies to CSV as well.
    protected = request(center + "/" + protected_file + "/preview", token_a2)
    assert protected["rows"] == [["id"], ["1"]] and not protected["canDownload"]
    request(center + "/" + protected_file + "/content", token_a2, expected=403)

    raw_file = preview_fixture("non-preview.bin", b"not supported")
    request(raw_file + "/preview", token_a, expected=415)
    print("通过：CSV/TSV 列解析、中文编码、文本回退、有限读取、预览审计及只读权限")
    request(center + "/" + cent_file + "/favorite", token_a, {"favorite":True}, method="PUT")
    assert cent_file in {row["id"] for row in request(center + "?view=favorites", token_a)}
    assert cent_file in {row["id"] for row in request(center + "?view=recent", token_a2)}
    bundle = request(center + "/download", token_a, {"ids": [cent_file, created["id"]]})
    with ZipFile(io.BytesIO(bundle)) as archive:
        assert archive.read("case-center.txt") == b"file center"
        assert archive.read(search_marker + ".txt") == sample.encode()
    request(center + "/actions", token_a, {"action":"move","ids":[folder],"parent":subfolder}, 400)
    request(center + "/actions", token_a, {"action":"move","ids":[cent_file],"parent":subfolder})
    item = request(center + "/" + cent_file, token_a)
    assert item["location"] == ["验证目录", "验证子目录"]
    nested_search = center + "/search?q=case-center.txt"
    nested = next(row for row in request(nested_search, token_a2) if row["id"] == cent_file)
    assert nested["location"] == item["location"] and nested["matchedName"]
    assert nested["canLocate"] and nested["locationIds"] == [folder, subfolder]
    assert request(nested_search, token_b) == []
    assert [row["id"] for row in request(center + "/search?q=" + quote("验证子目录"), token_a2)] == [subfolder]
    request(center + "/actions", token_a, {"action":"copy","ids":[cent_file],"parent":folder})
    assert any(row["name"] == "case-center.txt" for row in request(center + "?view=department&parent=" + folder, token_a))
    request(center + "/actions", token_a2, {"action":"trash","ids":[cent_file],"parent":""}, 403)
    request(center + "/actions", token_a, {"action":"trash","ids":[folder],"parent":""})
    assert folder in {row["id"] for row in request(center + "?view=trash", token_a)}
    request(center + "/" + cent_file + "/content", token_a, expected=404)
    assert request(nested_search, token_a) == []
    request(center + "/actions", token_a, {"action":"restore","ids":[folder],"parent":""})
    assert request(center + "/" + cent_file + "/content", token_a) == b"file center"
    personal = request(center + "/upload?view=personal&name=private-center.txt", token_a, b"private", 201)["id"]
    request(center + "/" + personal + "/content", token_a2, expected=404)
    private_search = center + "/search?q=private-center.txt"
    assert request(private_search, token_a2) == []
    personal_path = center + "/" + personal
    initial = request(personal_path, token_a)["permissions"]["revision"]
    request(personal_path + "/shares", token_a, {"members":["E002"]}, expected=428, method="PUT")
    request(personal_path + "/shares", token_a, {"members":["E002"]}, extra_headers={"If-Match":initial}, method="PUT")
    shared_hit, = request(private_search, token_a2)
    assert shared_hit["id"] == personal and not shared_hit["canLocate"] and shared_hit["locationIds"] == []
    shared_revision = request(personal_path, token_a)["permissions"]["revision"]
    request(personal_path + "/shares", token_a, {"members":["E003"]}, expected=403,
            extra_headers={"If-Match":shared_revision}, method="PUT")
    assert request(center + "/" + personal + "/content", token_a2) == b"private"
    request(center + "/" + personal + "/content", token_b, expected=404)
    assert personal in {row["id"] for row in request(center + "?view=shared", token_a)}
    assert personal in {row["id"] for row in request(center + "?view=received", token_a2)}
    request(personal_path + "/shares", token_a, {"members":[]}, extra_headers={"If-Match":shared_revision}, method="PUT")
    request(personal_path + "/shares", token_a, {"members":["E002"]}, expected=412,
            extra_headers={"If-Match":shared_revision}, method="PUT")
    request(center + "/" + personal + "/content", token_a2, expected=404)
    assert request(private_search, token_a2) == []
    assert any(event["action"]=="file_move" for event in request(center + "/" + cent_file, token_a)["activity"])
    print("通过：文件夹、上传下载、收藏、访问记录、批量下载、跨目录搜索及授权撤销、移动复制和回收恢复")

    folder_path = center + "/" + folder
    file_path = center + "/" + cent_file
    inherited_revision = request(file_path, token_a)["permissions"]["revision"]
    base_revision = request(folder_path, token_a)["permissions"]["revision"]
    policy = {"inherit":False,"download":False,"print":False,"watermark":False,
              "grants":[{"type":"person","subject":"E002","level":"read"}]}
    with ThreadPoolExecutor(max_workers=2) as pool:
        results = list(pool.map(lambda _: request(folder_path + "/permissions", token_a, policy,
            expected=(200,412), extra_headers={"If-Match":base_revision}, method="PUT"), range(2)))
    assert sum(result.get("ok") is True for result in results) == 1
    request(file_path + "/permissions", token_a, policy, expected=412,
            extra_headers={"If-Match":inherited_revision}, method="PUT")
    request(center + "/download", token_a2, {"ids":[cent_file]}, expected=403)
    request(folder_path + "/permissions", token_a, {"inherit":True},
            extra_headers={"If-Match":request(folder_path, token_a)["permissions"]["revision"]}, method="PUT")
    assert request(file_path + "/content", token_a2) == b"file center"
    print("通过：两会话并发授权仅一次提交成功、继承修订校验、旧协作面板拒绝、批量下载遵循授权")

    announcements = "/api/home/announcements"
    request(announcements, expected=401)
    assert request(announcements, token_a)["canPublish"]
    assert not request(announcements, token_b)["canPublish"]
    sample = {"title": "验收公告", "body": "仅用于隔离测试。"}
    request(announcements, token_a2, sample, expected=403)
    request(announcements, token_a, {"title": " ", "body": "text"}, expected=400)
    issued = request(announcements, token_a, sample, expected=201)
    assert request(announcements, token_b)["items"][0]["id"] == issued["id"]
    assert not request(announcements, token_a2)["items"][0]["read"]
    company_key = "company:" + issued["id"]
    assert any(row["key"] == company_key and row["preview"] == sample["body"]
               for row in request(notifications, token_a2)["items"])
    assert all(row["key"] != company_key for row in request(notifications, token_a)["items"])
    company_pending = request(notifications, token_a2)["pendingTotal"]
    company_pending_peer = request(notifications, token_b)["pendingTotal"]
    mark = announcements + "/" + issued["id"] + "/read"
    request(mark, token_a2, method="PUT", expected=204)
    request(mark, token_a2, method="PUT", expected=204)
    request(announcements + "/not-an-id/read", token_a2, method="PUT", expected=404)
    assert request(announcements, token_a2)["items"][0]["read"]
    assert not request(announcements, token_b)["items"][0]["read"]
    assert all(row["key"] != company_key for row in request(notifications, token_a2)["items"])
    assert any(row["key"] == company_key for row in request(notifications, token_b)["items"])
    assert request(notifications, token_a2)["pendingTotal"] == company_pending - 1
    assert request(notifications, token_b)["pendingTotal"] == company_pending_peer
    assert request("/api/home/tasks", token_a2) == {"items": [], "hasNext": False}
    accounts = request(admin_users, token_a)["items"]
    assert any(permission["id"] == "accounts" and permission["state"] == "生效" for permission in accounts[0]["permissions"])
    assert any(permission["id"] == "postAnnouncements" and permission["state"] == "未授权" for permission in accounts[1]["permissions"])
    print("通过：首页公司公告发布、账号隔离的已读状态、无权限发布拒绝及账号授权范围")

    import_prefix = "/api/performance/import-"
    assert request(import_prefix + "access", token_a)["canImport"]
    assert not request(import_prefix + "access", token_b)["canImport"]
    request(import_prefix + "template", token_b, expected=403)
    template = request(import_prefix + "template", token_a)
    csv_file = template + b"E001,100000.00,450.12,0.45,80,92.40\r\nE002,20000,60.01,0.30,88,10.11\r\n"
    data_month = "2091-11"
    suffix = "?name=monthly-check.csv&month=" + data_month
    preview_path = import_prefix + "preview" + suffix
    import_path = import_prefix + "commit" + suffix
    request(preview_path, token_b, csv_file, expected=403)
    request(preview_path, token_a, csv_file.replace(b"E002", b"E003"), expected=400)
    request(preview_path, token_a, csv_file.replace(b"E002", b"E001"), expected=400)
    preview = request(preview_path, token_a, csv_file)
    assert preview["principalCents"] == 12_000_000 and preview["recoveredCents"] == 51_013
    assert preview["commissionCents"] == 10_251
    checked = {"X-Import-Preview": preview["digest"]}
    request(import_path, token_a, csv_file.replace(b"60.01", b"60.10"), expected=409, extra_headers=checked)
    request(import_path.replace(data_month, "2091-12"), token_a, csv_file, expected=409, extra_headers=checked)
    with ThreadPoolExecutor(max_workers=2) as workers:
        replies = list(workers.map(lambda _: request(import_path, token_a, csv_file, expected=(200, 201), extra_headers=checked), range(2)))
    assert replies[0]["id"] == replies[1]["id"] and {value["duplicate"] for value in replies} == {True, False}
    assert request(preview_path, token_a, csv_file)["existingId"] == replies[0]["id"]
    changed = csv_file.replace(b"60.01", b"70.10")
    other_snapshot = request(preview_path, token_a, changed)
    assert other_snapshot["blockedReason"]
    request(import_path, token_a, changed, expected=409, extra_headers={"X-Import-Preview": other_snapshot["digest"]})
    monthly = "/api/performance?sort=recovery&month=" + data_month
    assert len(request(monthly, token_a)["rows"]) == 2
    assert request(monthly, token_a)["imports"][0]["kind"] == "月度汇总"
    assert request(monthly, token_b)["rows"] == []
    request("/api/performance/settlements", token_a, {"month": data_month}, expected=201)
    print("通过：月度业绩预览与入库、本部门已启用工号、跨部门拒绝、并发判重及结算快照")

    imports = "/api/performance/cpms-imports"
    assignments = imports + "/assignment"
    repayments = imports + "/repayment"
    request(assignments, expected=401)
    request(assignments, token_b, expected=403)
    request(assignments + "?department=B", token_a, expected=403)
    assignment_sheet = (
        "案件ID,委托方,业务类型,手别,持卡人,批次号,案件编号,币种,账号,卡号,身份证号,人民币,美元,欧元,折人民币金额,委托日期,退单日期,业务员,业务员编号,分案时间\n"
        "MOCK-1,委托测试,信用卡,一手,客户甲,批次甲,编号甲,CNY,000000018765,0000000012345678,000000000000001999,100,,,100,2026-11-01,,甲,E001,2026-11-02 15:20:40\n"
        "MOCK-2,委托测试,信用卡,一手,客户乙,批次乙,编号乙,CNY,****1234,,,200,,,200,2026-11-02,,乙,E002,\n"
        "MOCK-3,委托测试,信用卡,一手,客户丙,批次乙,编号丙,CNY,,,,不合法,,,300,2026-11-02,,丙,E002,\n"
    ).encode()
    repayment_sheet = (
        "案件ID,日期,客户姓名,手别,案件编号,币种,账号,余额,回款,扣款,纯回收,委托日期,业务员,卡号,是否结清,描述\n"
        "MOCK-OTHER,2026-11-23,客户丁,一手,其他案件,CNY,****1234,200,80,20,60,2026-11-02,甲,****5678,否,当日记录\n"
        "MOCK-OTHER,2026-11-23,客户丁,一手,其他案件,CNY,****1234,120,80,0,80,2026-11-02,甲,****5678,否,当日第二笔\n"
    ).encode()
    suffix = "?name=cpms-check.csv"
    request(assignments + "/preview" + suffix, token_a, repayment_sheet, expected=400)
    checked_assignment = request(assignments + "/preview" + suffix, token_a, assignment_sheet)
    assert (checked_assignment["total"], checked_assignment["success"], checked_assignment["batchCount"]) == (3, 2, 2)
    assert checked_assignment["failures"][0]["line"] == 4
    assert checked_assignment["failures"][0]["sourceId"] == "MOCK-3"
    assert "人民币金额格式" in checked_assignment["failures"][0]["problem"]
    assert request(assignments, token_a)["items"] == []
    assignment_token = {"X-Import-Preview": checked_assignment["digest"]}
    assignment_commit = assignments + "/commit" + suffix
    request(assignment_commit, token_a, assignment_sheet + b"\n", expected=409, extra_headers=assignment_token)
    with ThreadPoolExecutor(max_workers=2) as workers:
        results = list(workers.map(lambda _: request(assignment_commit, token_a, assignment_sheet,
                       expected=(200, 201), extra_headers=assignment_token), range(2)))
    assert {result["duplicate"] for result in results} == {True, False} and results[0]["id"] == results[1]["id"]
    assignment_id = results[0]["id"]
    detail_url = assignments + "/" + assignment_id
    assert request(assignments, token_a)["items"][0]["id"] == assignment_id
    request(detail_url, token_b, expected=403)
    request(repayments + "/" + assignment_id, token_a, expected=404)
    detail = request(detail_url, token_a)
    assert len(detail["headers"]) == 20 and len(detail["batches"]) == 2
    assert detail["lines"][0]["cells"][8:11] == ["****8765", "****5678", "****1999"]
    assert detail["lines"][0]["cells"][-1] == "2026-11-02 15:20:40"
    assert len(request(detail_url + "?failed=1&batch=" + quote("批次乙"), token_a)["lines"]) == 1
    request(detail_url + "/withdraw", token_a, {"batch": "批次甲"})
    after_batch = request(detail_url, token_a)
    assert after_batch["lines"][0]["withdrawn"] and not after_batch["lines"][1]["withdrawn"]
    request(detail_url + "/withdraw", token_a, {})
    assert request(detail_url, token_a)["file"]["withdrawn"]
    assert not request(assignments + "/preview" + suffix, token_a, assignment_sheet).get("existingId")
    checked_payment = request(repayments + "/preview" + suffix, token_a, repayment_sheet)
    assert (checked_payment["total"], checked_payment["success"], checked_payment["batchCount"]) == (2, 2, 0)
    payment = request(repayments + "/commit" + suffix, token_a, repayment_sheet, expected=201,
                      extra_headers={"X-Import-Preview": checked_payment["digest"]})
    payment_detail = request(repayments + "/" + payment["id"], token_a)
    assert len(payment_detail["headers"]) == 16 and payment_detail["batches"] == []
    assert [line["cells"][10] for line in payment_detail["lines"]] == ["60", "80"]
    assert request(monthly, token_a)["totals"]["recoveredCents"] == 51_013
    print("通过：CPMS 分类型登记、原始字段及脱敏、子批次与失败明细、并发防重、部门隔离和撤回")

    cases_filter = workspace + "?system=CPMS&ownership=imported"
    assert request(cases_filter, token_a)["rows"] == []
    assert "CPMS" not in request(workspace + "/options", token_a)["systems"]
    restored_assignment = request(assignment_commit, token_a, assignment_sheet, expected=201, extra_headers=assignment_token)
    restored_file = assignments + "/" + restored_assignment["id"]
    projection = request(cases_filter, token_a)
    assert projection["total"] == 2 and all(item["imported"] for item in projection["rows"])
    assert [item["sourceId"] for item in projection["rows"]] == ["MOCK-1", "MOCK-2"]
    assert request(cases_filter + "&batch=" + quote("批次甲"), token_a)["total"] == 1
    assert request(cases_filter.replace("ownership=imported", "ownership=unassigned"), token_a)["total"] == 0
    assert request(cases_filter, token_b)["total"] == 0
    assert "CPMS" in request(workspace + "/options", token_a)["systems"]
    assert "CPMS" not in request(workspace + "/options", token_b)["systems"]
    trace_path = "/api/cases/" + projection["rows"][0]["id"] + "/trace"
    request(trace_path, token_b, expected=404)
    read_only = request(trace_path, token_a2)["cpms"]
    assert read_only["paymentStatus"] == "restricted" and read_only["repayments"] == []
    assert {"持卡人", "折人民币金额"}.isdisjoint(field["label"] for field in read_only["fields"])
    case = request(trace_path, token_a)
    assert case["batch"]["sourceBatchCode"] == "批次甲"
    assert {"持卡人", "折人民币金额"}.issubset(field["label"] for field in case["cpms"]["fields"])
    assert case["cpms"]["paymentStatus"] == "checked" and case["cpms"]["repayments"] == []

    matched_sheet = repayment_sheet.replace(b"MOCK-OTHER", b"MOCK-1")
    preview_matched = request(repayments + "/preview" + suffix, token_a, matched_sheet)
    matched_result = request(repayments + "/commit" + suffix, token_a, matched_sheet, expected=201,
                             extra_headers={"X-Import-Preview": preview_matched["digest"]})
    records = request(trace_path, token_a)["cpms"]["repayments"]
    assert len(records) == 2 and all(item["date"] == "2026-11-23" for item in records)
    amounts = [next(field["value"] for field in row["fields"] if field["label"] == "纯回收") for row in records]
    assert amounts == ["60", "80"]
    assert request(trace_path + "?repaymentPage=2", token_a)["cpms"]["repayments"] == []

    collision_sheet = assignment_sheet.replace("客户甲".encode(), "客户复核".encode(), 1)
    preview_collision = request(assignments + "/preview" + suffix, token_a, collision_sheet)
    collision_result = request(assignment_commit, token_a, collision_sheet, expected=201,
                              extra_headers={"X-Import-Preview": preview_collision["digest"]})
    ambiguous = request(trace_path, token_a)["cpms"]
    assert ambiguous["paymentStatus"] == "ambiguous" and ambiguous["repayments"] == []
    request(assignments + "/" + collision_result["id"] + "/withdraw", token_a, {})
    assert len(request(trace_path, token_a)["cpms"]["repayments"]) == 2
    request(repayments + "/" + matched_result["id"] + "/withdraw", token_a, {})
    assert request(trace_path, token_a)["cpms"]["repayments"] == []
    request(restored_file + "/withdraw", token_a, {"batch": "批次甲"})
    request(trace_path, token_a, expected=404)
    assert request(cases_filter, token_a)["total"] == 1
    print("通过：CPMS 委案列表与详情、还款精确匹配、同日多笔、歧义保护、权限和撤回")

    paged_folder = request(center + "/folders", token_a, {"view": "department", "parent": "", "name": "分页验收目录"}, 201)["id"]
    staged = {}
    for index in range(22):
        name = f"page-{index:02}.txt"
        path = center + "/upload?view=department&parent=" + paged_folder + "&name=" + name
        staged[name] = request(path, token_a, b"pagination", 201)["id"]
    params = center + f"?view=department&parent={paged_folder}&size=20&sort=name&direction=asc"
    first = request(params + "&page=1", token_a2)
    second = request(params + "&page=2", token_a2)
    assert first["total"] == second["total"] == 22
    assert first["page"] == 1 and second["page"] == 2
    assert [row["name"] for row in first["items"] + second["items"]] == sorted(staged)
    assert request(params + "&page=99", token_a2)["page"] == 2
    assert request(params + "&page=1&q=page-01&type=other", token_a2)["items"][0]["id"] == staged["page-01.txt"]
    assert request(params + "&page=1&type=word", token_a2)["total"] == 0
    focused_path = params + "&focus=" + staged["page-21.txt"]
    focused = request(focused_path + "&page=1", token_a2)
    remaining = request(focused_path + "&page=2", token_a2)
    assert focused["items"][0]["id"] == staged["page-21.txt"]
    assert len({row["id"] for row in focused["items"] + remaining["items"]}) == focused["total"] == 22
    request(params + "&page=1&focus=invalid", token_a2, expected=400)
    request(params + "&page=1", token_b, expected=404)
    print("通过：文件目录服务端排序、跨页不重复、文件类型及名称筛选、跨部门拒绝")

    department_chat = "/api/chat/department"
    anchor = post_chat(department_chat, token_a, "断线补齐起点")["id"]
    request(department_chat + "/read", token_a, {"through": anchor})
    delivered = [
        post_chat(department_chat, token_a2, f"断线补齐 {index}")["id"]
        for index in range(55)
    ]
    snapshot = request(department_chat, token_a)
    assert snapshot["readThrough"] == anchor and snapshot["earlierUnread"]
    assert [row["id"] for row in snapshot["rows"]] == delivered[-50:]
    catchup = department_chat + f"?until={delivered[-1]}&after="
    first = request(catchup + str(anchor), token_a)
    rest = request(catchup + str(first["rows"][-1]["id"]), token_a)
    assert first["more"] and not rest["more"]
    assert [row["id"] for row in first["rows"] + rest["rows"]] == delivered
    request(department_chat + f"?after={anchor}&before={delivered[-1]}", token_a, expected=400)
    assert request(department_chat, token_a)["readThrough"] == anchor
    request(department_chat + "/read", token_a, {"through": delivered[-1]})
    assert request(department_chat, token_a)["readThrough"] == delivered[-1]
    print("通过：两个账号跨页补齐 55 条消息，前向游标范围，读取消息与更新已读分离")

    upload_key = str(uuid.uuid4())
    receipt = center + "/upload-receipt?request=" + upload_key
    target = center + f"/upload?view=department&parent={paged_folder}&name=receipt.txt&request={upload_key}"
    request(receipt, token_a, expected=404)
    with ThreadPoolExecutor(max_workers=2) as pool:
        committed, replayed = pool.map(lambda _: request(target, token_a, b"exact file bytes", (200, 201)), range(2))
    assert committed == replayed == request(receipt, token_a)
    request(receipt, token_a2, expected=404)
    request(target, token_a, b"different body", 409)
    request(target.replace("receipt.txt", "other.txt"), token_a, b"exact file bytes", 409)
    request(target.replace(upload_key, str(uuid.uuid4())), token_a, b"exact file bytes", 409)
    assert request(params + "&page=1&q=receipt.txt", token_a2)["total"] == 1
    print("通过：上传回执按账号隔离、并发重试返回原文件、变更内容和目录冲突被拒绝")

    versioned = request(center + "/upload?view=department&name=history-test.txt",
                        token_a, b"original", 201)["id"]
    item_path = center + "/" + versioned
    versions_path = item_path + "/versions"
    def condition(current):
        return {"If-Match":f'"v{current}"'}
    assert request(versions_path, token_a2)[0]["number"] == 1
    request(versions_path, token_a2, b"forbidden", 403, condition(1))
    request(versions_path, token_b, expected=404)
    with ThreadPoolExecutor(max_workers=2) as pool:
        attempts = list(pool.map(lambda _: request(versions_path, token_a, b"revision 2",
            (200,412), condition(1)), range(2)))
    assert [result["version"] for result in attempts if result.get("ok")] == [2]
    assert request(item_path + "/content?version=1", token_a2) == b"original"
    request(versions_path + "/1/restore", token_a, b"", 412, condition(1))
    assert request(versions_path + "/1/restore", token_a, b"", 200, condition(2))["version"] == 3
    assert request(item_path + "/content", token_a2) == b"original"
    assert request(item_path + "/content?version=2", token_a2) == b"revision 2"
    for number in range(4,53):
        assert request(versions_path, token_a, f"revision {number}".encode(), 200, condition(number-1))["version"] == number
    latest = request(versions_path, token_a2)
    earlier = request(versions_path + "?before=" + str(latest[-1]["number"]), token_a2)
    assert len(latest) == 50
    assert [row["number"] for row in latest + earlier] == list(range(52,0,-1))
    assert request(item_path + "/content?version=1", token_a2) == b"original"
    restrict = {"inherit":False,"download":False,"print":False,"watermark":False,
                "grants":[{"type":"person","subject":"E002","level":"read"}]}
    request(item_path + "/permissions", token_a, restrict, method="PUT",
            extra_headers={"If-Match":request(item_path, token_a)["permissions"]["revision"]})
    assert request(versions_path, token_a2)[0]["number"] == 52
    request(item_path + "/content?version=1", token_a2, expected=403)
    request(versions_path + "/1/restore", token_a2, b"", 403, condition(52))
    assert any(row["action"] == "file_version_restore" for row in request(item_path, token_a)["activity"])
    print("通过：普通文件 52 个版本及分页、并发写保护、历史恢复生成新版本、历史下载遵循当前权限")

    # A file transfer changes its effective owner, retaining ACL settings and the creator.
    usage = request(center + "/quota", token_a)
    handover_name = "handover-" + uuid.uuid4().hex + ".txt"
    personal_id = request(center + "/upload?view=personal&name=personal-handover.txt", token_a, b"personal", 201)["id"]
    owned_id = request(center + "/upload?view=department&name=" + handover_name, token_a, b"handover", 201)["id"]
    manager_path = center + "/ownership?q=" + handover_name
    transfer_path = center + "/" + owned_id + "/ownership"
    assert not request(manager_path, token_a2)["items"]
    assert request(manager_path, token_a)["items"][0]["owner"] == "演示员工 A1"
    transfer = {"owner": "演示员工 A1", "recipient": "E002"}
    request(transfer_path, token_a2, transfer, 404, method="PUT")
    request(transfer_path, token_a, {**transfer, "recipient": "E003"}, 404, method="PUT")
    request(center + "/" + personal_id + "/ownership", token_a, transfer, 404, method="PUT")
    request(transfer_path, token_a, transfer, method="PUT")
    assert request(manager_path, token_a2)["items"][0]["owner"] == "演示员工 A2"
    assert not request(manager_path, token_a)["items"]
    handed = request(center + "/" + owned_id, token_a2)
    assert handed["file"]["creator"] == "演示员工 A1" and handed["permissions"]["canManage"]
    assert any(event.get("ownership") == "演示员工 A1 → 演示员工 A2" for event in handed["activity"])
    assert request(center + "/" + owned_id + "/content", token_a2) == b"handover"
    after = request(center + "/quota", token_a)
    assert after["fileUsed"] == usage["fileUsed"] + len(b"personalhandover")
    assert after["fileUsed"] == sum(after["files"].values()) and after["files"]["versions"] > 0
    recipient_account = request(admin_users + "?q=E002", token_a)["items"][0]
    disabled_recipient = request(admin_users + "/E002", token_a, {"enabled": False,
        "roles": recipient_account["roles"], "revision": recipient_account["revision"]}, method="PUT")
    assert request(manager_path, token_a)["items"][0]["owner"] == "演示员工 A2"
    request(transfer_path, token_a, {"recipient": "E001", "owner": "演示员工 A2"}, method="PUT")
    assert request(manager_path, token_a)["items"][0]["owner"] == "演示员工 A1"
    request(admin_users + "/E002", token_a, {"enabled": True, "roles": recipient_account["roles"],
        "revision": disabled_recipient["revision"]}, method="PUT")
    assert request("/api/admin/configuration", token_a)["formal"] is False
    request("/api/admin/configuration", token_a2, expected=403)
    print("通过：部门文件交接、负责人变更审计、个人及跨部门隔离和空间用量")
