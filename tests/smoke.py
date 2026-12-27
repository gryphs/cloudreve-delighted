"""Start a disposable Cloudreve binary and exercise Delighted via its public API."""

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
from urllib.parse import urlencode
from urllib.request import Request, urlopen


class Client:
    def __init__(self, base):
        self.base = base
        self.token = ""

    def call(self, endpoint, data=None, method=None, *, deny=False):
        headers = {"Content-Type": "application/json"}
        if self.token:
            headers["Authorization"] = "Bearer " + self.token
        if data is not None and not isinstance(data, bytes):
            data = json.dumps(data).encode()
        with urlopen(Request(self.base + endpoint, data, headers, method=method), timeout=15) as result:
            obj = json.load(result)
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
        return self.call("/share", {"uri": uri, **opts}, "PUT").split("/")[-1]

    def settings(self, **opts):
        self.call("/admin/settings", {"settings": opts}, "PATCH")

    def upload(self, uri, body=b"hello"):
        result = self.call("/file/upload", {"uri": uri, "size": len(body)}, "PUT")
        self.call("/file/upload/" + result["session_id"] + "/0", body, "POST")
        return result["storage_policy"]["name"]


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

    paid = admin.share(root, price=10)
    path = "cloudreve://" + paid + "@share/"
    purchase = "/share/" + paid + "/purchase"
    assert member.files(path, deny=True) == 40083
    member.call(purchase, {"price": 10}, deny=True)
    user = admin.call("/admin/user/2")
    user["credits"] = 15
    admin.call("/admin/user/2", {"user": user}, "PUT")
    member.call(purchase, {"price": 9}, deny=True)
    for _ in range(2):
        member.call(purchase, {"price": 10})
    assert admin.call("/admin/user/2")["credits"] == 5
    assert admin.call("/admin/user/1")["credits"] == 10
    member.files(path)
    print("Atomic and idempotent purchases passed.")

    admin.settings(filter_mode="1", filter_domains="example.com", filter_plus="1")
    for addr in ["bad@other.test", "a+b@example.com"]:
        guest.call("/user", {"email": addr, "password": secrets.token_hex(16)}, deny=True)
    admin.settings(filter_mode="2", filter_domains="blocked.test")
    guest.call("/user", {"email": "bad@blocked.test", "password": secrets.token_hex(16)}, deny=True)
    print("Registration policies passed.")

    assert admin.call("/admin/activity")
    member.call("/admin/activity", deny=True)
    assert admin.call("/file/activity/" + folder["id"])
    member.call("/file/activity/" + folder["id"], deny=True)
    guest.call("/abuse", {"kind": "share", "id": link, "reason": "spam"}, deny=True)
    assert not admin.call("/admin/abuse")
    print("Activity access and report CAPTCHA enforcement passed.")

    group = admin.call("/admin/group/1")
    local = admin.call("/admin/policy", {"policy": {
        "type": "local", "name": "local2", "settings": {"chunk_size": 1048576},
        "file_name_rule": "{randomkey8}_{originname}",
    }}, "PUT")
    balanced = admin.call("/admin/policy", {"policy": {
        "type": "load_balance", "name": "distribution",
        "settings": {"children": [{"id": local["id"], "weight": 3}]},
    }}, "PUT")
    group["settings"]["policy_ids"] = [1, local["id"], balanced["id"]]
    admin.call("/admin/group/1", {"group": group}, "PUT")
    info = admin.call("/file/controls?" + urlencode({"uri": root}))
    policies = {v: k for k, v in info["policies"].items()}
    admin.call("/file/controls", {"uri": root, "policy": policies["distribution"]}, "PATCH")
    assert admin.upload(root + "/visible/routed.txt") == "local2"
    args = {"src": [root], "dst_policy_id": policies["Default storage policy"]}
    admin.call("/workflow/relocate", args)
    for _ in range(60):
        rows = admin.call("/workflow?page_size=10&category=general")["tasks"]
        if rows and rows[0]["status"] == "completed":
            break
        time.sleep(0.5)
    assert rows and rows[0]["status"] == "completed", rows
    routed = admin.info(root + "/visible/routed.txt")
    assert routed["extended_info"]["storage_policy"]["name"] == "Default storage policy"
    print("Directory inheritance, load balancing and storage transfer passed.")
    return admin, member, path


def verify_restart(admin, member, path):
    admin.relogin()
    member.relogin()
    assert admin.call("/admin/user/2")["credits"] == 5
    assert len(member.files(path)["files"]) == 1
    assert admin.info("cloudreve://my/Shared/visible/routed.txt")["size"] == 5
    print("Restart preserved users, permissions, purchases and uploaded files.")


def run(binary):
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
                verify(base)
            finally:
                proc.terminate()
                try:
                    proc.wait(10)
                except subprocess.TimeoutExpired:
                    proc.kill()


if __name__ == "__main__":
    run(Path(sys.argv[1] if len(sys.argv) > 1 else "./cloudreve").resolve())
