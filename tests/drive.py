"""User journeys run against each disposable deployment in smoke.py."""

from urllib.parse import quote, unquote, urlencode, urlsplit


WORKSPACE = "/file/workspace"
HOME = "cloudreve://my/"


def pages(client, endpoint, key, **params):
    """Use small pages so ties, gaps and the last cursor are exercised."""
    params.setdefault("page_size", 2)
    seen = set()
    while True:
        page = client.call(endpoint + "?" + urlencode(params))
        assert len(page[key]) <= params["page_size"]
        yield from page[key]
        token = page["pagination"].get("next_token")
        if not token:
            break
        assert token not in seen and len(seen) < 100, "Pagination did not terminate"
        seen.add(token)
        params["next_page_token"] = token


def workspace(client, view="starred", **params):
    items = list(pages(client, WORKSPACE, "files", view=view, **params))
    assert len({f["id"] for f in items}) == len(items), "Duplicate workspace file"
    return items


def verify_workspace(owner, reader, guest):
    root = HOME + "Workspace"
    folder = owner.create(root)
    sub = owner.create(root + "/Reports")
    source = root + "/Reports/budget.txt"
    owner.upload(source, b"review")
    before = owner.info(source)
    other = reader.create(HOME + "Independent")
    grant = owner.share(root, access={reader.id: 1})
    shared = "cloudreve://" + grant + "@share/Reports"

    record = WORKSPACE + "/" + before["id"]
    own_ids = [folder["id"], sub["id"], before["id"]]
    stars = {"ids": own_ids, "starred": True}
    guest.call(WORKSPACE + "?view=recent", deny=True)
    for outsider in (guest, reader):
        outsider.call(record, deny=True)
        outsider.call(WORKSPACE, stars, "PATCH", deny=True)
    # Even administrators' personal views must not contain another user's files.
    owner.call(WORKSPACE, {"ids": [before["id"], other["id"]], "starred": True}, "PATCH", deny=True)
    assert not workspace(owner)
    assert not workspace(reader)
    used = owner.call("/user/capacity")["used"]
    owner.call(WORKSPACE, stars, "PATCH")
    owner.call(WORKSPACE, stars, "PATCH")
    owner.call(WORKSPACE, {"ids": own_ids, "opened": True}, "PATCH")
    original = workspace(owner)
    assert {f["id"] for f in original} == set(own_ids)
    assert all(f["starred"] and f["starred_at"] for f in original)
    assert all(f["opened_at"] for f in workspace(owner, "recent"))
    assert [f["id"] for f in workspace(owner, q="budg")] == [before["id"]]
    assert owner.files(root + "/Reports")["files"][0]["starred"]
    assert owner.call("/user/capacity")["used"] == used
    after = owner.info(source)
    assert after["starred"] and after["updated_at"] == before["updated_at"]
    assert after["primary_entity"] == before["primary_entity"]
    visible = reader.files(shared)["files"][0]
    assert visible["id"] == before["id"]
    assert not {"starred", "starred_at", "opened_at"}.intersection(visible)
    assert not workspace(reader, "recent")

    # A new session resolves the same identity after two changes to the path.
    owner.relogin()
    name = "预算 #1 + 100%.txt"
    owner.call("/file/rename", {"uri": source, "new_name": name})
    renamed = root + "/Reports/" + quote(name)
    owner.move(renamed, root)
    resolved = owner.call(record)
    assert resolved["id"] == before["id"] and resolved["name"] == name
    assert unquote(urlsplit(resolved["path"]).path) == "/Workspace/" + name
    assert owner.download(resolved["path"]) == b"review"
    owner.move(resolved["path"], root + "/Reports", copy=True)
    copied = owner.info(renamed)
    assert copied["id"] != before["id"] and not copied.get("starred")

    # Trashing a parent detaches it. Its children still exist in the database.
    owner.call("/file", {"uris": [root]}, "DELETE")
    assert not workspace(owner) and not workspace(owner, "recent")
    owner.call(record, deny=True)
    trashed = next(f for f in owner.files("cloudreve://trash")["files"] if f["id"] == folder["id"])
    owner.call("/file/restore", {"uris": [trashed["path"]]})
    assert {f["id"] for f in workspace(owner)} == set(own_ids)
    owner.call(WORKSPACE, {"ids": [folder["id"]], "opened": False}, "PATCH")
    assert {f["id"] for f in workspace(owner, "recent")} == set(own_ids[1:])
    owner.call(WORKSPACE + "/recent", method="DELETE")
    assert not workspace(owner, "recent")
    owner.call(WORKSPACE, {"ids": [folder["id"]], "starred": False}, "PATCH")
    owner.call("/file", {"uris": [root + "/Reports"], "skip_soft_delete": True}, "DELETE")
    assert [f["id"] for f in workspace(owner)] == [before["id"]]
    print("Workspace privacy, paging, rename, copy, trash, restore and history passed.")


def verify_workspace_restart(owner, reader):
    [item] = workspace(owner)
    assert item["starred"] and owner.download(item["path"]) == b"review"
    assert not workspace(owner, "recent") and not workspace(reader)
    print("Restart preserved the star and the cleared history.")
