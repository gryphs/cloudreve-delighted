"""Start a disposable Cloudreve binary and exercise Delighted via its public API."""

import base64
from concurrent.futures import ThreadPoolExecutor
import io
import json
import os
from pathlib import Path
import secrets
import shutil
import socket
import subprocess
import sys
import tempfile
import time
from urllib.error import HTTPError
from urllib.parse import urlencode, urlsplit
from urllib.request import Request, urlopen
import zipfile

from drive import (
    verify_discussions,
    verify_inbox,
    verify_request_log,
    verify_reviews,
    verify_search,
    verify_workspace,
    verify_workspace_restart,
)
from storage import verify_file_identity, verify_recovery, verify_storage


class Client:
    def __init__(self, base):
        self.base = base
        self.token = ""

    def request(self, endpoint, data=None, method=None):
        headers = {"Content-Type": "application/json"}
        if self.token:
            headers["Authorization"] = "Bearer " + self.token
        if data is not None and not isinstance(data, bytes):
            data = json.dumps(data).encode()
        with urlopen(Request(self.base + endpoint, data, headers, method=method), timeout=15) as result:
            return json.load(result)

    def call(self, endpoint, data=None, method=None, *, deny=False):
        obj = self.request(endpoint, data, method)
        if deny:
            assert obj["code"] != 0, f"Unexpected success for {endpoint}"
            return obj["code"]
        assert obj["code"] == 0, (endpoint, obj.get("code"), obj.get("msg"))
        return obj.get("data")

    def login(self, name):
        args = {"email": name + "@example.com", "password": secrets.token_hex(16)}
        self.call("/user", args)
        self.credentials = args
        return self.relogin()

    def relogin(self):
        result = self.call("/session/token", self.credentials)
        self.token = result["token"]["access_token"]
        self.id = result["user"]["id"]
        return self

    def info(self, uri):
        return self.call("/file/info?" + urlencode({"uri": uri, "extended": "true"}))

    def files(self, uri, **opts):
        return self.call("/file?" + urlencode({"uri": uri}), **opts)

    def create(self, uri, **opts):
        return self.call("/file/create", {"uri": uri, "type": "folder"}, **opts)

    def share(self, uri, **opts):
        return self.call("/share", {"uri": uri, **opts}, "PUT").split("/s/")[1].split("/")[0]

    def move(self, src, dst, *, copy=False, **opts):
        return self.call("/file/move", {"uris": [src], "dst": dst, "copy": copy}, **opts)

    def download(self, uri, *, archive=False):
        links = self.call("/file/url", {"uris": [uri], "download": True, "archive": archive})
        uri = urlsplit(links["urls"][0]["url"])
        # The default site URL uses port 5212, mapped to a random port by Docker.
        base = self.base.removesuffix("/api/v4")
        with urlopen(base + uri.path + "?" + uri.query, timeout=15) as result:
            return result.read()

    def dav(self, account, path, body=None, method="GET"):
        secret = self.credentials["email"] + ":" + account["password"]
        auth = base64.b64encode(secret.encode()).decode()
        request = Request(self.base.removesuffix("/api/v4") + "/dav/" + path,
                          data=body, headers={"Authorization": "Basic " + auth}, method=method)
        try:
            with urlopen(request, timeout=15) as result:
                return result.status, result.read()
        except HTTPError as exc:
            with exc:
                return exc.code, exc.read()

    def settings(self, **opts):
        self.call("/admin/settings", {"settings": opts}, "PATCH")

    def upload(self, uri, body=b"hello"):
        result = self.call("/file/upload", {"uri": uri, "size": len(body)}, "PUT")
        self.call("/file/upload/" + result["session_id"] + "/0", body, "POST")
        return result["storage_policy"]["name"]


def collaboration(admin, member, guest, root, shared):
    home = "cloudreve://my/"
    file = shared + "visible/file.txt"
    assert member.download(file) == b"hello"
    guest.call("/file/url", {"uris": [file], "download": True}, deny=True)
    member.move(file, home, deny=True)
    member.move(file, home, copy=True)
    assert member.download(home + "file.txt") == b"hello"
    member.move(home + "file.txt", shared + "visible", copy=True, deny=True)
    member.create(shared + "working")
    member.move(home + "file.txt", shared + "working", copy=True)
    assert admin.download(root + "/working/file.txt") == b"hello"
    member.move(shared + "working/file.txt", shared)
    member.move(shared + "file.txt", shared + "working")
    guest.move(shared + "working/file.txt", shared, copy=True, deny=True)
    # A collaborator can move their own upload, but cannot move or delete a
    # parent if the owner's child rule denies removal.
    child = {"uri": root + "/working/file.txt", "access": {"everyone": 1}}
    admin.call("/file/controls", child, "PATCH")
    member.call("/file", {"uris": [shared + "working"]}, "DELETE", deny=True)
    member.create(shared + "other")
    member.move(shared + "working", shared + "other", deny=True)
    assert admin.download(root + "/working/file.txt") == b"hello"
    child["access"] = {}
    admin.call("/file/controls", child, "PATCH")
    member.move(shared + "working", shared + "other")
    member.call("/file", {"uris": [shared + "other"]}, "DELETE")
    assert [f["name"] for f in member.files(shared)["files"]] == ["visible"]
    print("Shared copy, move, deletion, nested restrictions and file bytes passed.")

    # A single-file link must never reveal other items in the same directory.
    link = admin.share(root + "/visible/file.txt", downloads=1)
    single = "cloudreve://" + link + "@share/"
    items = member.files(single)["files"]
    assert [x["name"] for x in items] == ["file.txt"]
    member.call("/file/info?" + urlencode({"uri": single + "sibling.txt"}), deny=True)
    def attempt(_):
        return member.request("/file/url", {"uris": [single + "file.txt"], "download": True})
    with ThreadPoolExecutor(max_workers=6) as pool:
        results = list(pool.map(attempt, range(6)))
    codes = [x["code"] for x in results]
    assert codes.count(0) == 1, codes
    member.files(single, deny=True)
    print("Single-file scope and concurrent last download passed.")


def abuse_and_activity(admin, member, guest, folder, root, link, shared):
    guest.call("/session/logins", deny=True)
    mine = member.call("/session/logins")
    assert len(mine) == 1 and mine[0]["action"] == "login_password" and mine[0]["ip"] and mine[0]["agent"]
    assert admin.call("/session/logins")[0]["id"] != mine[0]["id"]
    guest.call("/session/token", {**member.credentials, "password": "intentional wrong password"}, deny=True)
    assert member.call("/session/logins") == mine
    events = admin.call("/admin/activity")
    assert any(e.get("actor_user", {}).get("id") == member.id for e in events)
    assert any(e.get("correlation_id") and e.get("file") for e in events)
    assert any(e.get("status", 0) != 0 for e in events)
    page = admin.call("/admin/activity?before=" + str(events[0]["id"]))
    assert all(r["id"] < events[0]["id"] for r in page)
    assert not admin.call("/admin/activity?action=absent-action")
    assert admin.credentials["password"] not in json.dumps(events)
    assert member.token not in json.dumps(events)
    member.call("/admin/activity", deny=True)
    member.call("/admin/activity?page=1", deny=True)
    audit = admin.call("/admin/activity?page=1&page_size=5")
    assert len(audit["items"]) == 5
    counts = audit["counts"]
    assert counts["failed"] and counts["all"] == counts["failed"] + counts["success"]
    assert counts["all"] == audit["pagination"]["total_items"]
    empty = admin.call("/admin/activity?page=1&action=absent-action")
    assert empty["items"] == [] and empty["counts"] == {"all": 0, "success": 0, "failed": 0}
    assert admin.credentials["password"] not in json.dumps(audit) and member.token not in json.dumps(audit)
    failures = admin.call("/admin/activity?page=1&status=failed")
    assert all(r["status"] for r in failures["items"]) and failures["counts"] == counts
    traced = admin.call("/admin/activity?page=1&" + urlencode({
        "correlation_id": events[0]["correlation_id"], "ip": events[0]["ip"], "code": events[0].get("status", 0)
    }))
    assert traced["items"][0]["id"] == events[0]["id"]
    named = admin.call("/admin/activity?page=1&" + urlencode({"q": folder["name"]}))
    assert any(r.get("file", {}).get("id") == folder["id"] for r in named["items"])
    url = "/file/activity/" + folder["id"]
    personal = admin.call(url)
    assert personal and not any(e.get("ip") or e.get("agent") or e.get("actor") or e.get("target") for e in personal)
    assert admin.call(url + "?page=1&q=ignored") == personal
    member.call(url, deny=True)
    uri = shared + "visible"
    activity = "/file/activity/" + admin.info(root + "/visible")["id"] + "?" + urlencode({"uri": uri})
    member.call(activity, deny=True)
    admin.call("/file/controls", {"uri": root + "/visible", "access": {"everyone": 5}}, "PATCH")
    assert member.call(activity)
    member.call(url + "?" + urlencode({"uri": uri}), deny=True)
    admin.call("/file/controls", {"uri": root + "/visible", "access": {"everyone": 1}}, "PATCH")
    member.call(activity, deny=True)
    assert guest.call("/site/config/basic")["abuse_captcha"]
    report = {"kind": "share", "id": link, "reason": " spam ", "detail": " test "}
    guest.call("/abuse", report, deny=True)
    assert not admin.call("/admin/abuse")
    admin.settings(abuse_captcha="0")
    assert not guest.call("/site/config/basic")["abuse_captcha"]
    for change in ({"reason": "  "}, {"detail": "x"*2001}, {"kind": "bad"}, {"id": "invalid!"}):
        guest.call("/abuse", {**report, **change}, deny=True)
    guest.call("/abuse", report)
    member.call("/abuse", {**report, "kind": "user", "id": admin.id})
    member.call("/admin/abuse", deny=True)
    member.call("/admin/abuse?page=1", deny=True)
    rows = admin.call("/admin/abuse")
    assert len(rows) == 2
    user, share = rows
    assert user["target_user"]["id"] == admin.id and user["actor_user"]["id"] == member.id
    assert share["target_hash"] == link and share["file"]["id"] == folder["id"]
    assert share["reason"] == "spam" and share["detail"] == "test"
    assert "email" not in json.dumps(rows)
    resolve = "/admin/abuse/" + str(user["id"])
    member.call(resolve, {}, "PATCH", deny=True)
    admin.call("/admin/abuse/999999", {}, "PATCH", deny=True)
    admin.call(resolve, {}, "PATCH")
    resolved = admin.call("/admin/abuse?offset=1")[0]
    assert resolved["resolved"] and resolved["resolved_by"] == 1 and resolved["resolved_at"]
    admin.call(resolve, {}, "PATCH")
    assert admin.call("/admin/abuse?offset=1")[0]["resolved_at"] == resolved["resolved_at"]
    reports = admin.call("/admin/abuse?page=1&status=pending&q=SPAM")
    assert reports["counts"] == {"all": 2, "pending": 1, "resolved": 1}
    assert reports["items"] == [share]
    assert admin.call("/admin/abuse?page=1&kind=share&" + urlencode({"q": folder["name"]}))["items"] == [share]
    assert admin.call("/admin/abuse?page=2&page_size=1")["items"] == [resolved]
    review = admin.call("/admin/abuse?page=1&kind=user&resolved_by=1&q=test")
    assert review["items"][0]["resolver"]["id"] == admin.id
    assert "email" not in json.dumps(review)
    admin.settings(abuse_captcha="1")
    guest.call("/abuse", report, deny=True)
    print("Activity filtering, privacy, CAPTCHA, abuse reports and idempotent resolution passed.")


def revocation_and_uploads(admin, member, guest):
    root = "cloudreve://my/Revocation"
    admin.create(root)
    rights = {"guest": 3, "everyone": 5}
    link = admin.share(root, access=rights)
    path = "cloudreve://" + link + "@share/"
    set_access = lambda rules: admin.call("/share/" + link, {"uri": root, "access": rules})
    used = lambda: admin.call("/admin/user/1").get("storage", 0)

    for invalid in ({"downloads": -1}, {"downloads": 2**31}, {"expire": -1}, {"expire": 9223372037}):
        admin.call("/share", {"uri": root, **invalid}, "PUT", deny=True)
    member.call("/share/" + link, {"uri": "cloudreve://my/file.txt"}, deny=True)
    for remaining in (1, 0):
        before = used()
        name = path + "pending.txt"
        init = guest.call("/file/upload", {"uri": name, "size": 20}, "PUT")
        assert used() == before + 20
        endpoint = "/file/upload/" + init["session_id"] + "/0"
        set_access({"guest": remaining, "everyone": 5})
        guest.call(endpoint, b"x" * 20, "POST", deny=True)
        assert not admin.files(root)["files"], "Revoked upload left a new file"
        assert used() == before, "Revoked upload did not release its reservation"
        set_access(rights)
        guest.call(endpoint, b"x" * 20, "POST", deny=True)

    original = root + "/previous.txt"
    admin.upload(original, b"preserve")
    before = used()
    previous = admin.info(original)["primary_entity"]
    for remaining in (1, 0):
        init = member.call("/file/upload", {"uri": path + "previous.txt", "size": 20,
                           "entity_type": "version", "previous": previous}, "PUT")
        assert used() == before + 20
        set_access({"guest": 3, "everyone": remaining})
        member.call("/file/upload/" + init["session_id"] + "/0", b"y" * 20, "POST", deny=True)
        assert admin.download(original) == b"preserve"
        assert admin.info(original)["primary_entity"] == previous
        assert used() == before, "Revoked update did not release its reservation"
        set_access(rights)
    admin.call("/share/" + link, method="DELETE")
    print("Share expiration limits and revoked create/update sessions released all reservations.")


def multipart_upload(admin, folder):
    name = folder + "/multipart.bin"
    chunks = [b"a" * 1048576, b"b" * 1048576, b"last"]
    size = sum(map(len, chunks))
    before = admin.call("/admin/user/1")["storage"]
    init = admin.call("/file/upload", {"uri": name, "size": size}, "PUT")
    assert init["chunk_size"] == 1048576
    endpoint = "/file/upload/" + init["session_id"] + "/"
    for idx in ("-1", "3", "9223372036854775807"):
        admin.call(endpoint + idx, chunks[2], "POST", deny=True)
    admin.call(endpoint + "0", b"too short", "POST", deny=True)
    for idx in (2, 0, 0, 1):
        admin.call(endpoint + str(idx), chunks[idx], "POST")
    admin.call(endpoint + "2", chunks[2], "POST", deny=True)
    assert admin.download(name) == b"".join(chunks)
    assert admin.call("/admin/user/1")["storage"] == before + size
    admin.upload(folder + "/empty.txt", b"")
    assert admin.download(folder + "/empty.txt") == b""
    print("Out-of-order, repeated, incomplete and invalid chunks, empty files and final bytes passed.")


def share_lifecycle(admin, member):
    root = "cloudreve://my/History"
    admin.create(root)
    src = root + "/record.txt"
    admin.upload(src, b"private draft")
    previous = admin.info(src)["primary_entity"]
    endpoint = "/file/content?" + urlencode({"uri": src, "previous": previous})
    admin.call(endpoint, b"published", "PUT")
    admin.call(endpoint, b"outdated", "PUT", deny=True)
    source = admin.info(src)
    versions = {e["id"] for e in source["extended_info"]["entities"]}
    assert previous in versions and source["primary_entity"] != previous
    link = admin.share(src, access={member.id: 5})
    path = "cloudreve://" + link + "@share/record.txt"
    assert member.download(path) == b"published"
    viewed = member.info(path)
    assert previous not in {e["id"] for e in viewed["extended_info"]["entities"]}
    member.call("/file/url", {"uris": [path], "entity": previous}, deny=True)
    admin.call("/file/url", {"uris": [src], "entity": previous})
    edit = "/file/content?" + urlencode({"uri": path, "previous": source["primary_entity"]})
    member.call(edit, b"collaborative revision", "PUT")
    assert admin.download(src) == b"collaborative revision"
    member.call(edit, b"duplicate", "PUT", deny=True)
    assert admin.download(src) == b"collaborative revision"
    for access in ({"guest": 2}, {"group:" + member.id: 3}, {"unknown:id": 1}):
        admin.call("/share", {"uri": src, "access": access}, "PUT", deny=True)
        admin.call("/file/controls", {"uri": src, "access": access}, "PATCH", deny=True)
    paid = admin.share(src, price=1)
    member.call("/share/info/" + paid)
    admin.call("/file", {"uris": [root]}, "DELETE")
    member.call("/share/info/" + paid, deny=True)
    member.call("/share/" + paid + "/purchase", {"price": 1}, deny=True)
    member.call("/file/url", {"uris": [path]}, deny=True)
    assert admin.call("/admin/user/2")["credits"] == 5
    print("Share history, collaborative edits, invalid rules and trash checks passed.")


def dav_and_archive(admin, member, root):
    mount = admin.call("/devices/dav", {"uri": root, "name": "local-test", "proxy": True}, "PUT")
    payload = b"WebDAV transfer" * 2048
    status, _ = admin.dav(mount, "visible/dav.txt", payload, "PUT")
    assert status in (200, 201, 204), status
    source = root + "/visible/dav.txt"
    assert admin.info(source)["extended_info"]["storage_policy"]["name"] == "local2"
    assert admin.dav(mount, "visible/dav.txt") == (200, payload)
    admin.call("/devices/dav/" + mount["id"], method="DELETE")
    assert admin.dav(mount, "visible/dav.txt")[0] == 401
    link = admin.share(source, downloads=1)
    single = "cloudreve://" + link + "@share/"
    args = {"uri": single, "name": "limited", "readonly": True, "proxy": True}
    member.call("/devices/dav", args, "PUT", deny=True)
    # The default User group has neither WebDAV nor archive access. Enable
    # only WebDAV, archive downloads and WebDAV proxy for this test volume.
    group = admin.call("/admin/group/2")
    flags = bytearray(base64.b64decode(group["permissions"]))
    flags[0] |= (1 << 3) | (1 << 4) | (1 << 6)
    group["permissions"] = base64.b64encode(flags).decode()
    admin.call("/admin/group/2", {"group": group}, "PUT")
    mount = member.call("/devices/dav", args, "PUT")
    assert member.dav(mount, "dav.txt", b"no", "PUT")[0] == 403
    assert member.dav(mount, "dav.txt", method="HEAD")[0] == 200
    assert member.dav(mount, "dav.txt") == (200, payload)
    member.files(single, deny=True)
    member.call("/devices/dav/" + mount["id"], method="DELETE")
    private = root + "/visible/hidden"
    admin.create(private)
    admin.upload(private + "/private.txt", b"confidential")
    admin.call("/file/controls", {"uri": private, "access": {"everyone": 0}}, "PATCH")
    link = admin.share(root, downloads=1)
    shared = "cloudreve://" + link + "@share/"
    data = member.download(shared + "visible", archive=True)
    with zipfile.ZipFile(io.BytesIO(data)) as archive:
        assert archive.testzip() is None
        assert archive.namelist()
        for name in archive.namelist():
            assert not name.startswith("/") and ".." not in name.split("/") and "\\" not in name
            assert "hidden" not in name and "private.txt" not in name
        assert b"confidential" not in data
        names = [n for n in archive.namelist() if n.split("/")[-1] == "dav.txt"]
        assert len(names) == 1, archive.namelist()
        name = names[0]
        assert archive.read(name) == payload
    member.files(shared, deny=True)
    print("WebDAV routing, account revocation, read-only mode, archive bytes and download limits passed.")


def verify(base):
    guest = Client(base)
    admin = Client(base).login("alice")
    member = Client(base).login("bob")
    home = "cloudreve://my/"
    root = home + "Shared"
    folder = admin.create(root)
    link = admin.share(root, access={"guest": 3, "everyone": 1, member.id: 15})
    shared = "cloudreve://" + link + "@share/"
    guest.create(shared + "incoming")
    pending = shared + "incoming/cancel.txt"
    upload = guest.call("/file/upload", {"uri": pending, "size": 20}, "PUT")
    cancel = {"uri": pending, "id": upload["session_id"]}
    member.call("/file/upload", cancel, "DELETE", deny=True)
    guest.call("/file/upload", {**cancel, "id": "missing"}, "DELETE", deny=True)
    guest.call("/file/upload", cancel, "DELETE")
    assert not admin.files(root + "/incoming")["files"]
    guest.upload(shared + "incoming/file.txt")
    args = {"uri": shared + "incoming", "new_name": "visible"}
    guest.call("/file/rename", args, deny=True)
    member.call("/file/rename", args)
    admin.call("/file/controls", {"uri": root + "/visible", "access": {"guest": 0, "everyone": 1}}, "PATCH")
    assert not guest.files(shared)["files"]
    guest.files(shared + "visible", deny=True)
    assert len(member.files(shared + "visible")["files"]) == 1
    member.create(shared + "visible/no", deny=True)
    member.call("/file/controls", {"uri": shared, "access": {"guest": 15}}, "PATCH", deny=True)
    print("Share permissions, guest upload and nested restrictions passed.")

    shares = admin.call("/admin/share", {"page": 1, "page_size": 20, "order_by": "id", "order_direction": "asc"})
    sid = shares["shares"][0]["id"]
    admin.settings(default_symbolics=json.dumps([sid]))
    newcomer = Client(base).login("carol")
    items = newcomer.files(home)["files"]
    assert [x["name"] for x in items] == ["Shared"], items
    assert len(newcomer.files(home)["files"]) == 1
    print("Initial shortcuts passed.")

    collaboration(admin, member, guest, root, shared)
    paid = admin.share(root, price=10)
    path = "cloudreve://" + paid + "@share/"
    purchase = "/share/" + paid + "/purchase"
    assert member.files(path, deny=True) == 40083
    assert member.call(purchase, {"price": 10}, deny=True) == 40062
    user = admin.call("/admin/user/2")
    user["credits"] = 15
    admin.call("/admin/user/2", {"user": user, "expected_credits": 0}, "PUT")
    stale = admin.call("/admin/user/2")
    member.call(purchase, {"price": 9}, deny=True)
    with ThreadPoolExecutor(max_workers=8) as pool:
        codes = list(pool.map(lambda _: member.request(purchase, {"price": 10})["code"], range(8)))
    assert 0 in codes, codes
    member.call(purchase, {"price": 10})
    admin.call("/admin/user/2", {"user": {**stale, "credits": 18}, "expected_credits": 15}, "PUT", deny=True)
    admin.call("/admin/user/1", {"user": stale}, "PUT", deny=True)
    del stale["credits"]
    admin.call("/admin/user/2", {"user": stale}, "PUT")
    assert admin.call("/admin/user/2")["credits"] == 5
    assert admin.call("/admin/user/1")["credits"] == 10
    member.files(path)
    admin.settings(share_seller_percent="75")
    private = admin.share(root, is_private=True, password="ShortPwd", price=3)
    buy = "/share/" + private + "/purchase"
    member.call(buy, {"price": 3}, deny=True)
    member.call(buy, {"price": 3, "password": "Wrong"}, deny=True)
    assert admin.call("/admin/user/2")["credits"] == 5
    user3 = admin.call("/admin/user/3")
    user3["credits"] = 3
    admin.call("/admin/user/3", {"user": user3, "expected_credits": 0}, "PUT")
    newcomer.call(buy, {"price": 3, "password": "ShortPwd"})
    assert admin.call("/admin/user/1")["credits"] == 12
    assert not admin.call("/admin/user/3").get("credits")
    assert newcomer.files("cloudreve://" + private + ":ShortPwd@share/")["files"]
    guest.files("cloudreve://" + private + ":ShortPwd@share/", deny=True)
    admin.settings(share_seller_percent="100")
    print("Atomic and idempotent purchases, private shares and configurable split passed.")
    share_lifecycle(admin, member)
    revocation_and_uploads(admin, member, guest)

    for settings in ({"oidc_issuer": "http://example.org"}, {"filter_mode": "4"}, {"stripe_unit": "0"},
                     {"share_seller_percent": "101"}, {"share_seller_percent": "-1"},
                     {"stripe_currency": "invalid"}, {"filter_domains": "someone@example.org"},
                     {"filter_plus": "false"}, {"filter_domains": "broken..example"},
                     {"filter_domains": "example.com;test.org"}):
        admin.call("/admin/settings", {"settings": settings}, "PATCH", deny=True)
    # Multiple validations in a single request must all run.
    admin.call("/admin/settings", {"settings": {"filter_mode": "0", "stripe_unit": "invalid"}}, "PATCH", deny=True)
    secrets_payload = {key: secrets.token_urlsafe(32) for key in ("stripe_secret", "stripe_webhook", "oidc_secret")}
    response = admin.call("/admin/settings", {"settings": secrets_payload}, "PATCH")
    assert not any(response.values())
    assert not admin.call("/admin/settings", {"keys": list(secrets_payload)})
    admin.settings(filter_mode="1", filter_domains="example.com, alt.example.org", filter_plus="1")
    for addr in ["bad@other.test", "a+b@example.com"]:
        code = guest.call("/user", {"email": addr, "password": secrets.token_hex(16)}, deny=True)
        assert code == (40090 if "+" in addr else 40031)
    admin.settings(filter_mode="2", filter_domains="BLOCKED.test，bücher.example.\n blocked.test")
    domains = admin.call("/admin/settings", {"keys": ["filter_domains"]})
    assert domains["filter_domains"] == "blocked.test,xn--bcher-kva.example"
    guest.call("/user", {"email": "bad@xn--bcher-kva.example", "password": secrets.token_hex(16)}, deny=True)
    guest.call("/user", {"email": "bad@blocked.test", "password": secrets.token_hex(16)}, deny=True)
    print("Registration policies passed.")

    abuse_and_activity(admin, member, guest, folder, root, link, shared)

    group = admin.call("/admin/group/1")
    local = admin.call("/admin/policy", {"policy": {
        "type": "local", "name": "local2", "settings": {"chunk_size": 1048576},
        "file_name_rule": "{randomkey8}_{originname}",
    }}, "PUT")
    balanced = admin.call("/admin/policy", {"policy": {
        "type": "load_balance", "name": "distribution",
        "settings": {"children": [{"id": local["id"], "weight": 3}]},
    }}, "PUT")
    for children in ([], [{"id": local["id"], "weight": 0}], [{"id": local["id"], "weight": -1}],
                     [{"id": 999999, "weight": 1}], [{"id": balanced["id"], "weight": 1}],
                     [{"id": local["id"], "weight": 1}] * 2):
        admin.call("/admin/policy", {"policy": {"type": "load_balance", "name": "invalid",
                   "settings": {"children": children}}}, "PUT", deny=True)
    for ids in ([local["id"], 1], [1, 1], [1, 999999]):
        group["settings"]["policy_ids"] = ids
        admin.call("/admin/group/1", {"group": group}, "PUT", deny=True)
    group["settings"]["policy_ids"] = [1, local["id"], balanced["id"]]
    admin.call("/admin/group/1", {"group": group}, "PUT")
    policy_endpoint = "/admin/policy/" + str(local["id"])
    detail = admin.call(policy_endpoint)
    assert [g["id"] for g in detail["edges"]["groups"]] == [1]
    policies = admin.call("/admin/policy", {"page": 1, "page_size": 30, "order_by": "id", "order_direction": "asc"})
    for p in policies["policies"]:
        assert [g["id"] for g in p["edges"]["groups"]].count(1) == 1
    admin.call(policy_endpoint, None, "DELETE", deny=True)
    admin.call("/file/controls", {"uri": root}, "PATCH", deny=True)
    info = admin.call("/file/controls?" + urlencode({"uri": root}))
    policies = {v: k for k, v in info["policies"].items()}
    admin.call("/file/controls", {"uri": root, "policy": policies["distribution"]}, "PATCH")
    assert admin.upload(root + "/visible/routed.txt") == "local2"
    multipart_upload(admin, root + "/visible")
    dav_and_archive(admin, member, root)
    source = root + "/visible/routed.txt"
    older = admin.info(source)["primary_entity"]
    admin.call("/file/content?" + urlencode({"uri": source, "previous": older}), b"hello", "PUT")
    before = admin.info(source)
    original = before["primary_entity"]
    assert older != original
    assert {e["id"] for e in before["extended_info"]["entities"]} == {older, original}
    member.move(shared + "visible/routed.txt", home, copy=True)
    assert member.info(home + "routed.txt")["primary_entity"] == original
    admin.call("/file/controls", {"uri": source, "policy": policies["local2"]}, "PATCH", deny=True)
    member.call("/file/controls", {"uri": home, "policy": policies["local2"]}, "PATCH", deny=True)
    member.call("/workflow/relocate", {"src": [home], "dst_policy_id": policies["local2"]}, deny=True)
    admin.call("/workflow/relocate", {"src": [shared], "dst_policy_id": policies["local2"]}, deny=True)
    admin.call("/file/controls", {"uri": root, "policy": ""}, "PATCH")
    assert admin.upload(root + "/visible/reset.txt") == "Default storage policy"
    # At full quota, the owner cannot upload one more byte, but replacing the
    # same bytes in another storage policy should still succeed.
    used = admin.call("/admin/user/1")["storage"]
    admin.call("/admin/group/1", {"group": {**group, "max_storage": used}}, "PUT")
    admin.call("/file/upload", {"uri": root + "/over.txt", "size": 1}, "PUT", deny=True)
    guest.call("/file/upload", {"uri": shared + "over.txt", "size": 1}, "PUT", deny=True)
    args = {"src": [root, source], "dst_policy_id": policies["Default storage policy"]}
    admin.call("/workflow/relocate", args)
    for _ in range(60):
        rows = admin.call("/workflow?page_size=10&category=general")["tasks"]
        if rows and rows[0]["status"] == "completed":
            break
        time.sleep(0.5)
    assert rows and rows[0]["status"] == "completed", rows
    routed = admin.info(root + "/visible/routed.txt")
    assert admin.download(root + "/visible/routed.txt") == b"hello"
    assert routed["extended_info"]["storage_policy"]["name"] == "Default storage policy"
    versions = {e["id"] for e in routed["extended_info"]["entities"]}
    assert versions == {older, routed["primary_entity"]} and original not in versions
    assert routed["updated_at"] == before["updated_at"]
    assert admin.call("/admin/user/1")["storage"] == used
    assert member.download(home + "routed.txt") == b"hello"
    assert member.info(home + "routed.txt")["extended_info"]["storage_policy"]["name"] == "local2"
    admin.call("/admin/group/1", {"group": group}, "PUT")
    print("Policy inheritance, load balancing and quota-neutral relocation with history and copies passed.")
    verify_workspace(admin, member, guest)
    verify_inbox(admin, member, guest)
    verify_discussions(admin, member, guest)
    verify_reviews(admin, member, guest)
    verify_search(admin, member, guest)
    verify_storage(admin, member, guest)
    verify_recovery(admin, member, guest)
    verify_file_identity(admin, member, guest)
    return admin, member, path


def verify_restart(admin, member, path):
    admin.relogin()
    member.relogin()
    assert admin.call("/admin/user/2")["credits"] == 5
    assert len(member.files(path)["files"]) == 1
    assert admin.download("cloudreve://my/Shared/visible/routed.txt") == b"hello"
    assert len(admin.call("/admin/abuse")) == 2
    verify_workspace_restart(admin, member)
    print("Restart preserved users, permissions, purchases and uploaded files.")


def run(binary, *, scenario=None):
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        port = sock.getsockname()[1]
    addr = f"127.0.0.1:{port}"
    with tempfile.TemporaryDirectory() as tmp:
        app = shutil.copy2(binary, Path(tmp) / "cloudreve")
        env = {k: v for k, v in os.environ.items() if not k.startswith("CR_")}
        env["CR_CONF_System.Listen"] = addr
        log = Path(tmp) / "smoke.log"
        with log.open("wb") as stream, subprocess.Popen([app], cwd=tmp, env=env, stdout=stream, stderr=stream) as proc:
            try:
                base = "http://" + addr + "/api/v4"
                for _ in range(120):
                    if proc.poll() is not None:
                        raise AssertionError("Server exited during startup")
                    try:
                        Client(base).call("/site/ping")
                        break
                    except OSError:
                        time.sleep(0.25)
                else:
                    raise AssertionError("Startup timed out")
                assert "Static resource version mismatch" not in log.read_text()
                if scenario is None:
                    verify(base)
                else:
                    scenario(base, Path(tmp))
                verify_request_log(log.read_text())
            finally:
                proc.terminate()
                try:
                    proc.wait(10)
                except subprocess.TimeoutExpired:
                    proc.kill()


if __name__ == "__main__":
    run(Path(sys.argv[1] if len(sys.argv) > 1 else "./cloudreve").resolve())
