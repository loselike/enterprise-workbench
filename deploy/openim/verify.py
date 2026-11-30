"""Check live, scoped delivery through the optional real OpenIM Server."""
import contextlib
import http.client
import json
import os
import sys
import uuid
from urllib.error import HTTPError
from urllib.parse import quote, urlsplit
from urllib.request import Request, urlopen

base = os.environ["WB_TEST_BASE"]
a = os.environ["WB_DEMO_TEAM_A_TOKEN"]
a2 = os.environ["WB_DEMO_TEAM_A_SECOND_TOKEN"]
b = os.environ["WB_DEMO_TEAM_B_TOKEN"]


def request(path, token=None, payload=None, status=200, method=None, content_type="application/json"):
    headers = {"Authorization": "Bearer " + token} if token else {}
    if payload is not None:
        headers["Content-Type"] = content_type
        if content_type == "application/json":
            payload = json.dumps(payload).encode()
    req = Request(base + path, data=payload, headers=headers, method=method)
    try:
        response = urlopen(req, timeout=10)
    except HTTPError as exc:
        response = exc
    with response:
        assert response.status == status, (path, response.status, status)
        data = response.read()
        return json.loads(data) if data else None


def send(path, marker):
    boundary = uuid.uuid4().hex
    body = (f"--{boundary}\r\nContent-Disposition: form-data; name=\"body\"\r\n\r\n"
            f"{marker}\r\n--{boundary}--\r\n").encode()
    return request(path, a, body, status=201, content_type=f"multipart/form-data; boundary={boundary}")


@contextlib.contextmanager
def stream(path, token, status=200):
    url = urlsplit(base)
    assert url.scheme == "http" and url.hostname == "127.0.0.1"
    client = http.client.HTTPConnection(url.hostname, url.port, timeout=8)
    try:
        headers = {"Authorization": "Bearer " + token} if token else {}
        client.request("GET", path + "/events", headers=headers)
        with client.getresponse() as response:
            assert response.status == status, (path, response.status, status)
            if status == 200:
                assert response.getheader("Content-Type").startswith("text/event-stream")
                assert response.readline() == b"event: ready\n"
                assert response.readline() == b"data: {}\n"
                assert response.readline() == b"\n"
            yield response
    finally:
        client.close()


def assert_update(response):
    assert response.readline() == b"event: update\n"
    assert response.readline() == b"data: {}\n"
    assert response.readline() == b"\n"


if "--fallback" in sys.argv:
    marker = "OpenIM 服务暂停时发送 " + uuid.uuid4().hex
    body = send("/api/chat/department", marker)
    assert any(row["id"] == body["id"] and row["body"] == marker for row in request("/api/chat/department", a2)["rows"])
    print("通过：OpenIM 停机期间消息提交与现有 HTTP 同步")
    sys.exit(0)

threads = request("/api/chat", a2)
department = "/api/chat/department"
group = "/api/chat/" + next(row["key"] for row in threads if row["title"] == "权限验收群")
assert next(row for row in threads if row["key"] == "department")["liveMessages"]
with stream(department, None, 401), stream(group, b, 404), stream("/api/chat/direct", b, 404):
    pass

# A callback for an unknown notice fails to generate a refresh.
with stream(department, a2) as live:
    request("/api/openim/callback/callbackAfterSendSingleMsgCommand", payload={
        "callbackCommand": "callbackAfterSendSingleMsgCommand", "sendID": "imAdmin",
        "recvID": "sunny_workbench_delivery", "ex": "0" * 48,
    })
    marker = "OpenIM 部门消息 " + uuid.uuid4().hex
    body = send(department, marker)
    assert_update(live)
    assert any(row["id"] == body["id"] and row["body"] == marker for row in request(department, a2)["rows"])
    assert all(row["body"] != marker for row in request(department, b)["rows"])

with stream("/api/chat/direct", a2) as active:
    dm = send("/api/chat/direct", "OpenIM 私聊 " + uuid.uuid4().hex)
    assert_update(active)
    assert any(row["id"] == dm["id"] for row in request("/api/chat/direct", a2)["rows"])

with stream("/api/chat", None, 401):
    pass
with stream("/api/chat", a2) as inbox:
    send(department, "OpenIM 会话列表订阅 部门 " + uuid.uuid4().hex)
    assert_update(inbox)
    send("/api/chat/direct", "OpenIM 会话列表订阅 私聊 " + uuid.uuid4().hex)
    assert_update(inbox)
    membership = send(group, "OpenIM 会话列表订阅 群聊 " + uuid.uuid4().hex)
    assert_update(inbox)
    assert any(row["id"] == membership["id"] for row in request(group, a2)["rows"])

with stream(group, a2) as active:
    marker_before = "OpenIM 群成员 " + uuid.uuid4().hex
    before_remove = send(group, marker_before)
    search_before = "/api/chat/search?q=" + quote(marker_before)
    assert_update(active)
    assert any(row["id"] == before_remove["id"] for row in request(search_before, a2))
    request(group + "/group-management/members", a, {"action": "remove", "members": ["E002"]})
    send(group, "OpenIM 移出群后的消息 " + uuid.uuid4().hex)
    assert active.readline() == b"", "a removed member must receive no update on the open stream"
    request(group, a2, status=404)
    request(group + "/history", a2, status=404)
    assert request(search_before, a2) == []
    with stream(group, a2, 404):
        pass

request(group + "/group-management/members", a, {"action": "invite", "members": ["E002"]})
assert all(row["id"] != before_remove["id"] for row in request(group, a2)["rows"])
assert request(search_before, a2) == []
with stream(group, a2) as active:
    after_join = send(group, "OpenIM 重新入群后的消息 " + uuid.uuid4().hex)
    assert_update(active)
    assert any(row["id"] == after_join["id"] for row in request(group, a2)["rows"])

with stream("/api/chat", None, 401):
    pass
with stream("/api/chat", a2) as inbox:
    direct = send("/api/chat/direct", "OpenIM 全站未读 " + uuid.uuid4().hex)
    assert_update(inbox)
    assert any(row.get("messageId") == str(direct["id"]) for row in request("/api/notifications", a2)["items"])
    request(group + "/group-management", a, {"announcement": "OpenIM 群公告提醒"}, method="PUT")
    assert_update(inbox)
    assert any(row["category"] == "group-announcement" and row["preview"] == "OpenIM 群公告提醒"
               for row in request("/api/notifications", a2)["items"])
    announcement = request("/api/home/announcements", a, {"title": "OpenIM 公司公告", "body": "全站提醒验收"}, status=201)
    assert_update(inbox)
    assert any(row["key"] == "company:" + announcement["id"] for row in request("/api/notifications", a2)["items"])
print("通过：全站 SSE 私聊、群公告和公司公告的实时更新")

print("通过：真实 OpenIM 回调、两账号消息同步、跨部门隔离、移出群断开推送、入群历史边界")
