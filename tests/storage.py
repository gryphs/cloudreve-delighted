"""Capacity, version usage and recovery scenarios for the disposable test deployment."""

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
