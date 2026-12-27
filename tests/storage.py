"""Capacity, version usage and recovery scenarios for the disposable test deployment."""

from concurrent.futures import ThreadPoolExecutor
from urllib.parse import urlencode

from drive import HOME, WORKSPACE, pages, workspace


def verify_storage(owner, reader, guest):
    analysis = WORKSPACE + "/storage"
    root = HOME + "SpaceCheck"
    folder = owner.create(root)
    copies = root + "/Archive"
    owner.create(copies)
    src = root + "/SpaceCheck-Short.txt"
    another = root + "/SpaceCheck-Large.txt"
    empty = root + "/SpaceCheck-Empty.txt"
    before = owner.call(analysis)
    other_account = reader.call(analysis)
    guest.call(analysis, deny=True)

    def usage():
        quota = owner.call("/user/capacity")["used"]
        values = owner.call(analysis)
        assert owner.call("/user/capacity")["used"] == quota, "Reading analysis changed quota"
        return tuple(values[k] - before[k] for k in ("current_bytes", "history_bytes", "auxiliary_bytes", "history_count"))

    def rows(view):
        return workspace(owner, view, q="SpaceCheck-", page_size=1)

    owner.upload(src, b"a" * 127)
    previous = owner.info(src)["primary_entity"]
    owner.call("/file/content?" + urlencode({"uri": src, "previous": previous}), b"x" * 8, "PUT")
    current = owner.info(src)["primary_entity"]
    assert usage() == (8, 127, 0, 1)
    owner.move(src, copies, copy=True)
    owner.upload(another, b"z" * 25)
    owner.call("/file/create", {"uri": empty, "type": "file"})
    assert usage() == (41, 254, 0, 2)
    cursor = owner.call(WORKSPACE + "?view=largest&page_size=1")["pagination"]["next_token"]
    for who, view in [(owner, "versions"), (reader, "largest")]:
        who.call(WORKSPACE + "?" + urlencode({"view": view, "next_page_token": cursor}), deny=True)
    assert not workspace(reader, "largest", q="SpaceCheck-")
    assert reader.call(analysis) == other_account
    by_size = rows("largest")
    assert [r["size"] for r in by_size] == [25, 8, 8, 0]
    assert [r["history_count"] for r in by_size] == [0, 1, 1, 0]
    assert [r["history_bytes"] for r in by_size] == [0, 127, 127, 0]
    by_history = rows("versions")
    assert len(by_history) == 2 and all(r["history_count"] == 1 and r["history_bytes"] == 127 for r in by_history)
    assert [r["id"] for r in by_history] == [r["id"] for r in by_size[1:3]]

    owner.call("/file/version/current", {"uri": src, "version": previous})
    assert usage() == (160, 135, 0, 2)
    assert rows("largest")[0]["size"] == 127
    assert [r["history_bytes"] for r in rows("versions")] == [127, 8]
    owner.call("/file/version", {"uri": src, "version": current}, "DELETE")
    assert usage() == (160, 127, 0, 1)
    assert len(rows("versions")) == 1
    owner.call("/file", {"uris": [root]}, "DELETE")
    assert not rows("largest") and not rows("versions")
    assert usage() == (160, 127, 0, 1)
    trashed = next(f for f in pages(owner, "/file", "files", uri="cloudreve://trash") if f["id"] == folder["id"])
    owner.call("/file/restore", {"uris": [trashed["path"]]})
    assert len(rows("largest")) == 4 and len(rows("versions")) == 1
    print("Storage analysis, version ranking, shared byte references and trash accounting passed.")


def verify_recovery(owner, reader, guest):
    root = HOME + "TrashReview"
    owner.create(root)
    alt = HOME + "ManualRecovery"
    owner.create(alt)
    path = root + "/Review.txt"
    part = root + "/Notes.txt"
    owner.upload(path, b"old draft")
    first = owner.info(path)
    owner.call(WORKSPACE, {"ids": [first["id"]], "starred": True}, "PATCH")
    owner.upload(part, b"summary")
    note_id = owner.info(part)["id"]

    def remove(*paths, client=owner, **extra):
        return client.request("/file", {"uris": paths, "report": True, **extra}, "DELETE")

    def restore(*paths, client=owner, **extra):
        return client.request("/file/restore", {"uris": paths, "report": True, **extra})

    def trash_paths():
        return {f["id"]: f["path"] for f in pages(owner, "/file", "files", uri="cloudreve://trash")}

    result = remove(path, root + "/NotFound.txt", part)
    assert result["code"] and result.get("aggregated_error")
    sent = result["data"]["trashed"]
    assert len(sent) == 2 and all(r["path"] == trash_paths()[r["id"]] for r in sent)
    old = next(r["path"] for r in sent if r["id"] == first["id"])
    other = next(r["path"] for r in sent if r["id"] != first["id"])
    assert restore(old, client=reader)["code"] and restore(old, client=guest)["code"]
    owner.upload(path, b"new draft")
    result = restore(old, other)
    assert result["code"] and result["data"]["restored"] == [other]
    assert owner.download(path) == b"new draft" and owner.download(part) == b"summary"
    assert first["id"] in trash_paths()
    new = remove(path)["data"]["trashed"][0]["path"]
    assert new != old
    assert restore(old)["data"]["restored"] == [old]
    assert owner.download(path) == b"old draft" and owner.info(path)["id"] == first["id"]
    assert restore(old)["code"]
    assert restore(new, dst="cloudreve://trash/")["code"]
    assert restore(new, dst="cloudreve://" + reader.id + "@my/")["code"]
    assert restore(new, dst=alt)["data"]["restored"] == [new]
    assert owner.download(alt + "/Review.txt") == b"new draft"
    link = owner.share(root, access={reader.id: 9})
    shared = "cloudreve://" + link + "@share/Notes.txt"
    removed = remove(shared, client=reader)
    assert not removed["code"] and not (removed.get("data") or {}).get("trashed")
    assert "Notes.txt" not in [f["name"] for f in pages(owner, "/file", "files", uri=root)]
    note_path = trash_paths()[note_id]
    assert restore(note_path)["data"]["restored"] == [note_path]
    assert owner.download(part) == b"summary"
    entry = remove(path)["data"]["trashed"][0]["path"]
    result = remove(root, skip_soft_delete=True)
    assert not result["code"] and not (result.get("data") or {}).get("trashed")
    assert restore(entry)["code"] and entry in trash_paths().values()
    assert restore(entry, dst=alt)["code"] and owner.download(alt + "/Review.txt") == b"new draft"
    with ThreadPoolExecutor(max_workers=2) as pool:
        results = list(pool.map(lambda _: restore(entry, dst=HOME), range(2)))
    assert sum(r["code"] == 0 for r in results) == 1
    assert [uri for r in results for uri in (r.get("data") or {}).get("restored", [])] == [entry]
    assert owner.download(HOME + "Review.txt") == b"old draft"
    restored = owner.info(HOME + "Review.txt")
    assert restored["id"] == first["id"] and restored["starred"]
    owner.call(WORKSPACE, {"ids": [first["id"]], "starred": False}, "PATCH")
    print("Precise trash receipts, partial restores, conflicts, alternate locations and recipient isolation passed.")


def verify_file_identity(owner, reader, guest):
    root = HOME + "IdentityCheck"
    copies = root + "/Copies"
    owner.create(root)
    owner.create(copies)
    src = root + "/records.txt"
    owner.upload(src, b"before")
    old = owner.info(src)
    args = {"uri": src, "previous": old["primary_entity"], "file_id": old["id"]}
    owner.call("/file/content?" + urlencode(args), b"after", "PUT")
    current = owner.info(src)
    owner.move(src, copies, copy=True)
    owner.call("/file/rename", {"uri": src, "new_name": "original.txt"})
    renamed = root + "/original.txt"
    owner.move(copies + "/records.txt", root)
    replacement = owner.info(src)
    assert replacement["id"] != current["id"]
    assert replacement["primary_entity"] == current["primary_entity"]
    used = owner.call("/user/capacity")["used"]

    # A previous entity alone cannot distinguish the two files.
    stale = {"uri": src, "file_id": current["id"], "version": old["primary_entity"]}
    assert owner.call("/file/version/current", stale, deny=True) == 409
    assert owner.call("/file/version", stale, "DELETE", deny=True) == 409
    update = {**args, "previous": current["primary_entity"]}
    for uri in (src, root + "/missing.txt"):
        for edit in (update, {"file_id": current["id"]}):
            endpoint = "/file/content?" + urlencode({**edit, "uri": uri})
            assert owner.call(endpoint, b"wrong object", "PUT", deny=True) == 409
    for uri in (src, renamed):
        assert owner.download(uri) == b"after"
        versions = owner.info(uri)["extended_info"]["entities"]
        assert {v["id"] for v in versions} == {old["primary_entity"], current["primary_entity"]}
    assert owner.call("/user/capacity")["used"] == used
    assert owner.request("/file/info?" + urlencode({"uri": root + "/missing.txt"}))["code"]

    # Clearing a stale version check is allowed only on the same file.
    shared = owner.share(root, access={reader.id: 21})
    uri = "cloudreve://" + shared + "@share/records.txt"
    correct = {**args, "uri": uri, "file_id": replacement["id"]}
    assert reader.call("/file/content?" + urlencode(correct), b"stale", "PUT", deny=True) == 40076
    correct.pop("previous")
    reader.call("/file/content?" + urlencode(correct), b"collaborator", "PUT")
    assert owner.download(src) == b"collaborator" and owner.download(renamed) == b"after"
    swap = {**stale, "uri": renamed}
    owner.call("/file/version/current", swap)
    assert owner.download(renamed) == b"before"
    owner.call("/file/version", {**swap, "version": current["primary_entity"]}, "DELETE")
    assert owner.download(src) == b"collaborator"

    preserved = {"uris": [src], "file_ids": [current["id"]]}
    for permanent in (True, False):
        owner.call("/file", {**preserved, "skip_soft_delete": permanent}, "DELETE", deny=True)
        assert owner.info(src)["id"] == replacement["id"]
    other = owner.create(root + "/Folder")
    owner.call("/file", {**preserved, "uris": [src, other["path"]]}, "DELETE", deny=True)
    result = owner.request("/file", {"uris": [src, other["path"]], "file_ids": [current["id"], other["id"]],
                                     "report": True}, "DELETE")
    assert result["code"] and [f["id"] for f in result["data"]["trashed"]] == [other["id"]]
    assert owner.info(src)["id"] == replacement["id"]
    print("Stale paths cannot edit, change versions or delete a copy with the same entities.")

    # Save As cannot turn a collision into an in-place edit. This also covers
    # the same file addressed through a collaboration link.
    def create_only(target, **extra):
        return "/file/content?" + urlencode({"uri": target, "create_only": "true", **extra})

    before = owner.call("/user/capacity")["used"]
    for extra in ({"file_id": replacement["id"]}, {"previous": current["primary_entity"]}):
        assert owner.call(create_only(src, **extra), b"unexpected", "PUT", deny=True) == 40001
    assert owner.call(create_only(src), b"unexpected", "PUT", deny=True) == 40004
    assert reader.call(create_only(uri), b"unexpected", "PUT", deny=True) == 40004
    assert owner.call("/user/capacity")["used"] == before
    assert owner.download(src) == b"collaborator"

    dst = root + "/draft.txt"
    drafts = [b"first draft", b"second draft"]
    with ThreadPoolExecutor(max_workers=2) as pool:
        results = list(pool.map(lambda data: owner.request(create_only(dst), data, "PUT")["code"], drafts))
    assert results.count(0) == 1, results
    winner = drafts[results.index(0)]
    assert owner.download(dst) == winner
    assert len(owner.info(dst)["extended_info"]["entities"]) == 1
    assert owner.call("/user/capacity")["used"] == before + len(winner)
    print("Concurrent Save As keeps a single new file with the exact winning contents and quota.")
