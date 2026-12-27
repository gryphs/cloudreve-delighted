"""User journeys run against each disposable deployment in smoke.py."""

import json
import secrets
from datetime import datetime
from urllib.parse import quote, unquote, urlencode, urlsplit
from urllib.request import Request, urlopen


WORKSPACE = "/file/workspace"
HOME = "cloudreve://my/"
SHARE_PASSWORD = secrets.token_hex(12)
SEARCH_TERM = "find" + secrets.token_hex(12)
PAGE_QUERY = "query" + secrets.token_hex(12)


def verify_request_log(log):
    for label, marker in (("password", SHARE_PASSWORD), ("search", SEARCH_TERM), ("navigation", PAGE_QUERY)):
        assert marker not in log, "Exposed " + label + " value in the server log"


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
    trashed = next(f for f in pages(owner, "/file", "files", uri="cloudreve://trash") if f["id"] == folder["id"])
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
    [review] = workspace(owner, "reviews", q="Queue-B")
    [topic] = thread_list(owner, {"file_id": review["id"], "uri": review["path"]})
    assert review["open_threads"] == 1 and topic["body"] == "Private check"
    assert not workspace(reader, "reviews")
    print("Restart preserved the star, the cleared history and private reviews.")


RECEIVED = "/share/received"


def received(client, **params):
    rows = list(pages(client, RECEIVED, "shares", **params))
    assert len({row["id"] for row in rows}) == len(rows)
    return {row["id"]: row for row in rows}


def verify_inbox(owner, reader, guest):
    root = HOME + "Deliveries"
    src = root + "/Review"
    folder = owner.create(root)
    owner.create(src)
    doc = src + "/Budget.txt"
    owner.upload(doc, b"review")
    group = "group:" + reader.call("/user/me")["group"]["id"]
    explicit = {reader.id: 1}
    # The dialog stays open on one device while another device renames the
    # selected file. Reusing the old path must not deliver the replacement.
    selected = HOME + "SelectedBeforeSharing.txt"
    owner.upload(selected, b"intended")
    target = owner.info(selected)
    form = {"uri": selected, "file_id": target["id"], "access": explicit}
    before_delivery = set(received(reader))
    owner.call("/file/rename", {"uri": selected, "new_name": "ArchivedSelection.txt"})
    assert owner.call("/share", form, "PUT", deny=True) == 409
    owner.upload(selected, b"private replacement")
    assert owner.call("/share", form, "PUT", deny=True) == 409
    for bad in (None, "", 42, "not-valid"):
        owner.call("/share", {**form, "file_id": bad}, "PUT", deny=True)
    assert not owner.info(selected)["extended_info"].get("shares")
    assert set(received(reader)) == before_delivery
    form["uri"] = HOME + "ArchivedSelection.txt"
    checked = owner.share(**form)
    assert reader.download("cloudreve://" + checked + "@share/ArchivedSelection.txt") == b"intended"
    wrong = {**form, "file_id": owner.info(selected)["id"], "access": {reader.id: 0}}
    assert owner.call("/share/" + checked, wrong, deny=True) == 409
    assert checked in received(reader)
    owner.call("/share/" + checked, method="DELETE")
    link = owner.share(src, access=explicit, note="Internal note")
    group_link = owner.share(doc, access={group: 5}, downloads=1, expire=3600)
    both = owner.share(src, access={group: 15, reader.id: 1})
    deny = owner.share(src, access={group: 1, reader.id: 0, "everyone": 1})
    public = owner.share(src, access={"guest": 1, "everyone": 1})
    locked = owner.share(doc, access=explicit, is_private=True, password=SHARE_PASSWORD, note="Internal note")
    paid = owner.share(src, access=explicit, price=59)
    sample = {link, group_link, both, deny, public, locked, paid}
    guest.call(RECEIVED, deny=True)
    assert not sample.intersection(received(owner))
    before = owner.call("/share/info/" + link)["visited"]
    items = received(reader)
    assert sample.intersection(items) == {link, group_link, both, locked, paid}
    assert items[link]["owner"]["id"] == owner.id
    assert items[link]["via"] == "user" and items[group_link]["via"] == "group"
    assert items[both]["via"] == "user" and items[both]["access_mask"] == 1
    assert items[locked]["password_protected"] and not items[locked].get("name")
    assert items[paid]["price"] == 59
    for query in ("", "?password=wrong"):
        preview = reader.call("/share/info/" + locked + query)
        assert not preview["unlocked"] and not preview.get("name") and not preview.get("source_type")
    unlocked = reader.call("/share/info/" + locked + "?password=" + SHARE_PASSWORD)
    assert unlocked["unlocked"] and unlocked["name"] == "Budget.txt"
    # Share credentials can also appear inside a nested file URI or a page URL.
    path = "cloudreve://" + locked + ":" + SHARE_PASSWORD + "@share/"
    reader.files(path)
    owner.files(src + "?name=" + SEARCH_TERM)
    url = owner.base.removesuffix("/api/v4") + "/home?" + urlencode({"path": path, "q": PAGE_QUERY})
    with urlopen(url, timeout=10) as page:
        assert b'<div id="root"' in page.read()
    for row in items.values():
        assert not {"password", "source_uri", "url", "access", "note", "balance"}.intersection(row)
        assert not {"email", "group", "credits"}.intersection(row["owner"])
    # The hidden file name must not be discoverable by filtering.
    assert sample.intersection(received(reader, q="Budget")) == {group_link}
    assert owner.call("/share/info/" + link)["visited"] == before
    for blocked in (deny, locked, paid):
        reader.files("cloudreve://" + blocked + "@share/", deny=True)

    def set_child(rules):
        owner.call("/file/controls", {"uri": src, "access": rules}, "PATCH")

    # The single-file share is also subject to its immediate parent.
    set_child({reader.id: 0})
    assert not sample.intersection(received(reader))
    set_child({})
    deadline = owner.call("/share/info/" + group_link)["expires"]
    assert reader.download("cloudreve://" + group_link + "@share/Budget.txt") == b"review"
    assert group_link not in received(reader)
    # A permission edit from a form opened before the download must not
    # reactivate the link or extend its deadline.
    form = {"uri": doc, "access": {group: 17}, "downloads": 1, "expire": 7200,
            "keep_downloads": True, "keep_expire": True}
    owner.call("/share/" + group_link, form)
    record = next(s for s in owner.info(doc)["extended_info"]["shares"] if s["id"] == group_link)
    assert record["expired"] and record["remain_downloads"] == 0 and record["expires"] == deadline
    assert group_link not in received(reader)
    # Changing just one limit still works, including legacy whole-form edits.
    owner.call("/share/" + group_link, {**form, "keep_downloads": False})
    assert received(reader)[group_link]["access_mask"] == 17
    assert owner.call("/share/info/" + group_link)["expires"] == deadline
    owner.call("/share/" + group_link, {"uri": doc, "access": {group: 5}, "downloads": 1})
    assert not owner.call("/share/info/" + group_link).get("expires")
    assert reader.download("cloudreve://" + group_link + "@share/Budget.txt") == b"review"
    owner.call("/share/" + link, {"uri": src, "access": {"everyone": 1}})
    assert link not in received(reader)
    owner.call("/share/" + link, {"uri": src, "access": explicit})
    assert link in received(reader)
    owner.call("/share/" + link, method="DELETE")
    assert link not in received(reader)
    reader.call("/share/info/" + link, deny=True)
    owner.call("/file", {"uris": [root]}, "DELETE")
    assert not sample.intersection(received(reader))
    trashed = next(f for f in pages(owner, "/file", "files", uri="cloudreve://trash") if f["id"] == folder["id"])
    owner.call("/file/restore", {"uris": [trashed["path"]]})
    assert sample.intersection(received(reader)) == {both, locked, paid}
    print("Received shares respect targeted rules, source visibility, passwords, prices and revocation.")


COMMENTS = "/file/comments"


def thread_list(client, target, status="open", parent=None):
    query = {**target, "status": status, "page_size": 1}
    if parent:
        query["parent_id"] = parent["id"]
    result = []
    tokens = set()
    while True:
        page = client.call(COMMENTS + "/list", query)
        rows = page["comments"]
        assert len(rows) <= query["page_size"]
        result.extend(rows)
        token = page["pagination"].get("next_token")
        if not token:
            break
        assert token not in tokens and len(tokens) < 30
        tokens.add(token)
        query["next_page_token"] = token
    assert len({c["id"] for c in result}) == len(result)
    return result


def verify_discussions(owner, reader, guest):
    root = HOME + "Review"
    folder = owner.create(root)
    src = root + "/Proof.txt"
    owner.upload(src, b"Version 1")
    original = owner.info(src)
    mine = {"file_id": original["id"], "uri": src}

    def invite(rights):
        key = owner.share(root, access={reader.id: rights})
        return key, {**mine, "uri": "cloudreve://" + key + "@share/Proof.txt"}

    def change(target, row, **fields):
        return {**target, "id": row["id"], "revision": row["revision"], **fields}

    key, team = invite(17)
    _, second = invite(17)
    _, view = invite(1)
    _, legacy = invite(15)
    for client, target in ((guest, team), (reader, mine), (reader, view), (reader, legacy)):
        client.call(COMMENTS + "/list", target, deny=True)
        client.call(COMMENTS, {**target, "body": "blocked"}, "PUT", deny=True)
    reader.call("/file/rename", {"uri": team["uri"], "new_name": "changed.txt"}, deny=True)
    reader.call("/file", {"uris": [team["uri"]]}, "DELETE", deny=True)
    reader.call("/file/content?" + urlencode({"uri": team["uri"], "previous": original["primary_entity"]}),
                b"replacement", "PUT", deny=True)
    assert reader.download(team["uri"]) == b"Version 1"
    private = owner.call(COMMENTS, {**mine, "body": "Private review checklist"}, "PUT")
    assert private["scope"] == "private"
    assert not thread_list(reader, team)
    text = "核对金额：<b>USD 1,000</b> & 文件名"
    root_note = reader.call(COMMENTS, {**team, "body": text}, "PUT")
    assert root_note["body"] == text and root_note["scope"] == "shared"
    assert root_note["author"]["id"] == reader.id and "email" not in root_note["author"]
    assert root_note["can_edit"] and root_note["can_resolve"]
    assert [c["id"] for c in thread_list(owner, mine)] == [root_note["id"], private["id"]]
    assert not thread_list(reader, second)
    reader.call(COMMENTS + "/list", {**second, "parent_id": root_note["id"]}, deny=True)
    reader.call(COMMENTS + "/list", {**team, "file_id": folder["id"]}, deny=True)
    reader.call(COMMENTS, change(second, root_note, body="wrong audience"), "PATCH", deny=True)
    reader.call(COMMENTS, change(team, private), "DELETE", deny=True)
    edited = reader.call(COMMENTS, change(team, root_note, body="Confirm totals"), "PATCH")
    assert edited["revision"] > root_note["revision"]
    assert reader.call(COMMENTS, change(team, root_note, body="stale"), "PATCH", deny=True) == 409
    reply_args = {"parent_id": root_note["id"], "body": "Checked"}
    reply = owner.call(COMMENTS, {**mine, **reply_args}, "PUT")
    assert reply["scope"] == "shared"
    reader.call(COMMENTS, change(team, reply), "DELETE", deny=True)
    assert [r["body"] for r in thread_list(reader, team, parent=root_note)] == ["Checked"]
    [current] = thread_list(reader, team)
    assert current["reply_count"] == 1
    done = owner.call(COMMENTS, change(mine, current, resolved=True), "PATCH")
    assert done["resolved"] and not thread_list(reader, team)
    reader.call(COMMENTS, {**team, **reply_args}, "PUT", deny=True)
    [closed] = thread_list(reader, team, "resolved")
    reopened = owner.call(COMMENTS, change(mine, closed, resolved=False), "PATCH")
    assert not reopened["resolved"]
    reader.call(COMMENTS, change(team, reopened), "DELETE")
    [removed] = thread_list(reader, team)
    assert removed["deleted"] and not removed.get("body")
    assert thread_list(owner, mine, parent=removed)[0]["id"] == reply["id"]
    # Changing the file's ACL below is itself a metadata update.
    assert owner.info(src)["updated_at"] == original["updated_at"]

    owner.call("/file/controls", {"uri": src, "access": {reader.id: 1}}, "PATCH")
    reader.call(COMMENTS + "/list", team, deny=True)
    owner.call("/file/controls", {"uri": src, "access": {}}, "PATCH")
    assert thread_list(reader, team)[0]["id"] == removed["id"]
    owner.call("/share/" + key, {"uri": root, "access": {reader.id: 1}})
    reader.call(COMMENTS + "/list", team, deny=True)
    owner.call("/share/" + key, method="DELETE")
    reader.call(COMMENTS, {**team, **reply_args}, "PUT", deny=True)
    assert owner.download(src) == b"Version 1"
    owner.call("/file", {"uris": [root]}, "DELETE")
    owner.call(COMMENTS + "/list", mine, deny=True)
    reader.call(COMMENTS + "/list", second, deny=True)
    print("Private and per-link discussion scopes, replies, conflict handling and revocation passed.")


def verify_reviews(owner, reader, guest):
    root = HOME + "ReviewQueue"
    folder = owner.create(root)
    file1 = root + "/Queue-A.txt"
    file2 = root + "/Queue-B.txt"
    owner.upload(file1)
    owner.upload(file2)
    a = owner.info(file1)
    b = owner.info(file2)
    one = owner.share(root, access={reader.id: 17})
    two = owner.share(file1, access={reader.id: 17})
    shared = {"file_id": a["id"], "uri": "cloudreve://" + one + "@share/Queue-A.txt"}
    single = {"file_id": a["id"], "uri": "cloudreve://" + two + "@share/Queue-A.txt"}
    mine = {"file_id": a["id"], "uri": file1}
    outsider = reader.call(COMMENTS, {**shared, "body": "First scope"}, "PUT")
    other = reader.call(COMMENTS, {**single, "body": "Second scope"}, "PUT")
    owner.call(COMMENTS, {"file_id": b["id"], "uri": file2, "body": "Private check"}, "PUT")
    folder_scope = {"file_id": folder["id"], "uri": "cloudreve://" + one + "@share/"}
    reader.call(COMMENTS, {**folder_scope, "body": "Check the folder"}, "PUT")
    assert not workspace(reader, "reviews")
    guest.call(WORKSPACE + "?view=reviews", deny=True)

    def queue():
        return workspace(owner, "reviews", q="Queue-", page_size=1)

    assert [r["id"] for r in workspace(owner, "reviews", q="ReviewQueue")] == [folder["id"]]
    assert [r["id"] for r in queue()] == [b["id"], a["id"]]
    reply = owner.call(COMMENTS, {**mine, "body": "Reply to the first", "parent_id": outsider["id"]}, "PUT")
    head, tail = queue()
    assert head["id"] == a["id"] and head["open_threads"] == 2 and head["last_thread_at"]
    assert tail["id"] == b["id"] and tail["open_threads"] == 1
    assert not {"body", "comments", "share_id", "author"}.intersection(head)

    [previous] = thread_list(reader, shared)
    owner.call(COMMENTS, {**mine, "id": reply["id"], "revision": reply["revision"], "body": "Updated reply"}, "PATCH")
    stale = {**shared, "id": previous["id"], "revision": previous["revision"], "resolved": True}
    assert reader.call(COMMENTS, stale, "PATCH", deny=True) == 409
    assert queue()[0]["last_thread_at"] != head["last_thread_at"]

    # Revoking one link never turns its records into a new link's feedback.
    owner.call("/share/" + two, method="DELETE")
    roots = thread_list(owner, mine)
    assert {r["id"] for r in roots} == {outsider["id"], other["id"]}
    for row in roots:
        closed = owner.call(COMMENTS, {**mine, "id": row["id"], "revision": row["revision"], "resolved": True}, "PATCH")
    assert [r["id"] for r in queue()] == [b["id"]]
    owner.call(COMMENTS, {**mine, "id": closed["id"], "revision": closed["revision"], "resolved": False}, "PATCH")
    owner.call("/file/rename", {"uri": file1, "new_name": "Queue-A #2.txt"})
    renamed = queue()[0]
    assert renamed["id"] == a["id"] and renamed["name"] == "Queue-A #2.txt" and renamed["open_threads"] == 1
    owner.call("/file", {"uris": [root]}, "DELETE")
    assert not queue()
    trashed = next(f for f in pages(owner, "/file", "files", uri="cloudreve://trash") if f["id"] == folder["id"])
    owner.call("/file/restore", {"uris": [trashed["path"]]})
    assert len(queue()) == 2
    print("Owner review queue groups threads, follows activity and respects privacy, renames and trash.")


def verify_search(owner, reader, guest):
    root = HOME + "Search"
    owner.create(root)
    cases = {"budget.txt": 13, "statement.txt": 6, "budget.png": 4, "BUDGET2.TXT": 1}
    for name, size in cases.items():
        owner.upload(root + "/" + name, b"x" * size)

    def matches(query, target=root, client=owner):
        uri = target + "?" + query
        rows = list(pages(client, "/file", "files", uri=uri, page_size=2))
        assert len({r["id"] for r in rows}) == len(rows)
        return {r["name"] for r in rows}

    budget = {"budget.txt", "BUDGET2.TXT"}
    documents = "category=document&name=budget&case_folding"
    assert matches(documents) == budget
    assert matches("category=document&name=budget&name=2&case_folding") == {"BUDGET2.TXT"}
    assert matches("category=document&name=budget&name=statement&case_folding&use_or") == budget | {"statement.txt"}
    assert matches("category=document&type=folder") == set()
    assert matches("size_gte=7") == {"budget.txt"}
    assert matches("size_gte=6&size_lte=6") == {"statement.txt"}
    assert matches("size_lte=4") == {"budget.png", "BUDGET2.TXT"}
    assert matches(documents + "&size_gte=3") == {"budget.txt"}
    assert matches("category=document&updated_lte=1") == set()

    sample = root + "/budget.txt"
    created = owner.info(sample)["created_at"]
    second = int(datetime.fromisoformat(created.replace("Z", "+00:00")).timestamp())
    bounds = urlencode({"created_gte": second, "created_lte": second, "name": "budget.txt"})
    assert matches(bounds) == {"budget.txt"}
    patch = {"key": "dav:review", "value": "checked"}
    owner.call("/file/metadata", {"uris": [sample], "patches": [patch]}, "PATCH")
    tag = urlencode({"exact_meta_dav:review": "checked"})
    assert matches(documents + "&" + tag) == {"budget.txt"}
    assert matches(urlencode({"meta_dav:review": "check"})) == {"budget.txt"}
    owner.call("/file/metadata", {"uris": [sample], "patches": [{**patch, "remove": True}]}, "PATCH")
    assert not matches(tag)

    folder = root + "/private"
    owner.create(folder)
    owner.upload(folder + "/budget-later.txt")
    owner.call("/file/controls", {"uri": folder, "access": {reader.id: 0}}, "PATCH")
    key = owner.share(root, access={reader.id: 1})
    assert matches(documents) == budget | {"budget-later.txt"}
    assert matches(documents, "cloudreve://" + key + "@share/", reader) == budget
    single = owner.share(sample, access={reader.id: 1})
    assert matches(documents, "cloudreve://" + single + "@share/", reader) == {"budget.txt"}
    assert not matches("name=statement", "cloudreve://" + single + "@share/", reader)

    # Deployments with streamed searches also serve the browser's JSON client.
    shared = "cloudreve://" + key + "@share/?" + documents
    address = reader.base + "/file?" + urlencode({"uri": shared, "page_size": 30})
    owner.settings(use_sse_for_search="1")
    try:
        for mime in ("text/event-stream", "application/json"):
            headers = {"Accept": mime, "Authorization": "Bearer " + reader.token}
            with urlopen(Request(address, headers=headers), timeout=15) as result:
                assert result.headers.get_content_type() == mime, (mime, result.headers.get_content_type())
                if mime == "application/json":
                    rows = json.load(result)["data"]["files"]
                else:
                    events = result.read().decode().splitlines()
                    assert "event: list" in events
                    rows = [r for i, line in enumerate(events) if line == "event: file"
                            for r in json.loads(events[i + 1].removeprefix("data:"))]
                assert {r["name"] for r in rows} == budget and len(rows) == len(budget)
    finally:
        owner.settings(use_sse_for_search="0")

    for name in ("item%_one.txt", "item-Xone.txt"):
        owner.upload(root + "/" + quote(name), b"literal")
    for term in ("item%_", "*%_one.txt"):
        assert matches(urlencode({"name": term})) == {"item%_one.txt"}
    owner.call("/file", {"uris": [folder]}, "DELETE")
    assert matches(documents) == budget
    # Trash entries are renamed internally. Only their original names are meaningful here.
    original = "Quote #1 + 100% 空白.txt"
    source = root + "/" + quote(original)
    owner.upload(source, b"trash copy")
    original_id = owner.info(source)["id"]
    owner.call("/file", {"uris": [source]}, "DELETE")
    trash_query = "cloudreve://trash/?" + urlencode({"category": "document", "name": "100% 空白"})
    assert [r["id"] for r in pages(owner, "/file", "files", uri=trash_query)] == [original_id]
    print("Combined search, one-sided size limits, literal characters and shared subtree privacy passed.")
