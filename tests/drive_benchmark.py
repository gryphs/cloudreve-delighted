"""Time first-page reads in a disposable, populated SQLite installation."""

import argparse
from contextlib import closing
from pathlib import Path
import sqlite3
from statistics import median
from time import perf_counter
from urllib.parse import urlencode

from drive import COMMENTS, HOME, WORKSPACE
from smoke import Client, run


def populate(db, copies, name="fixture.txt", prefix="Budget-", *, stride=25):
    # Model copies of a single versioned file. Bypass upload and copy time to
    # isolate list costs. Only the server just created by smoke.run is used.
    seed, owner = db.execute(
        "SELECT id, owner_id FROM files WHERE name = ?", (name,)
    ).fetchone()
    pattern = prefix + "%"
    with db:
        db.execute("""
            WITH RECURSIVE n(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM n WHERE i < ?)
            INSERT INTO files (created_at, updated_at, type, name, size, primary_entity,
                               is_symbolic, file_children, storage_policy_files, owner_id)
            SELECT created_at, updated_at, type, printf(?, i), size, primary_entity,
                   is_symbolic, file_children, storage_policy_files, owner_id
              FROM files CROSS JOIN n WHERE id = ?
        """, (copies, prefix + "%06d.txt", seed))
        db.execute("""
            INSERT INTO file_entities (file_id, entity_id)
            SELECT id, entity_id FROM files CROSS JOIN
                (SELECT entity_id FROM file_entities WHERE file_id = ?)
             WHERE name LIKE ?
        """, (seed, pattern))
        db.execute("""
            UPDATE entities SET reference_count = reference_count + ?
             WHERE id IN (SELECT entity_id FROM file_entities WHERE file_id = ?)
        """, (copies, seed))
        db.execute("""
            INSERT INTO workspace_entries (starred_at, opened_at, file_id, user_id)
            SELECT starred_at + id, 0, id, ? FROM files CROSS JOIN
                (SELECT starred_at FROM workspace_entries WHERE file_id = ?)
             WHERE name LIKE ? AND id % 10 = 0
        """, (owner, seed, pattern))
    topics(db, seed, pattern, stride=stride)
    return seed


def topics(db, seed, pattern, *, stride=1, resolved=False):
    with db:
        db.execute("""
            INSERT INTO file_comments (share_id, parent_id, body, resolved, deleted, reply_count,
                                       revision, created_at, updated_at, file_id, author_id)
            SELECT 0, 0, 'Review', ?, 0, 0, 1, stamp + id, stamp + id, id, owner_id
              FROM files CROSS JOIN (SELECT created_at AS stamp FROM file_comments WHERE file_id = ?)
             WHERE name LIKE ? AND id % ? = 0
        """, (resolved, seed, pattern, stride))


def measure(owner, label, endpoint, expected=None):
    durations = []
    for _ in range(6):
        start = perf_counter()
        response = owner.call(endpoint)
        durations.append(1000 * (perf_counter() - start))
        if expected is not None:
            assert response == expected, label
        else:
            ids = {file["id"] for file in response["files"]}
            assert len(ids) == len(response["files"]) == 30, label
            if label == "reviews":
                assert all(file["open_threads"] == 1 and file["name"].startswith("Budget-")
                           for file in response["files"])
    print(f"{label:16s} first {durations[0]:8.2f} ms   median of next five {median(durations[1:]):8.2f} ms")


def benchmark(base, temp, copies, storage, mixed):
    owner = Client(base).login("benchmark")
    root = HOME + "Items"
    owner.create(root)
    sample = root + "/fixture.txt"
    owner.upload(sample, b"a" * 127)
    source = owner.info(sample)
    args = {"uri": sample, "previous": source["primary_entity"]}
    owner.call("/file/content?" + urlencode(args), b"current", "PUT")
    owner.call(COMMENTS, {"uri": sample, "file_id": source["id"], "body": "Review"}, "PUT")
    owner.call(WORKSPACE, {"ids": [source["id"]], "starred": True}, "PATCH")
    if mixed:
        other = Client(base).login("other")
        uri = HOME + "another.txt"
        other.upload(uri)
        other.call(COMMENTS, {"uri": uri, "file_id": other.info(uri)["id"], "body": "Other"}, "PUT")
    database = temp / "data" / "cloudreve.db"
    assert database.is_file()
    with closing(sqlite3.connect(database)) as db:
        seed = populate(db, copies)
        if mixed:
            topics(db, seed, "Budget-%", resolved=True)
            populate(db, copies, "another.txt", "Other-", stride=1)
    print(f"{copies:,} copies, one folder, two shared versions per file, stars every 10th file, reviews every 25th")
    if mixed:
        print(f"Additional load: {copies:,} resolved topics and {copies:,} files under review by another account")
    for view in ("starred", "reviews"):
        measure(owner, view, WORKSPACE + "?view=" + view)
    query = {"uri": root + "?category=document&name=Budget&case_folding", "page_size": 30}
    measure(owner, "documents", "/file?" + urlencode(query))
    if storage:
        for view in ("largest", "versions"):
            measure(owner, view, WORKSPACE + "?view=" + view)
        measure(owner, "analysis", WORKSPACE + "/storage", {
            "current_bytes": 7 * (copies + 1),
            "history_bytes": 127 * (copies + 1),
            "auxiliary_bytes": 0,
            "history_count": copies + 1,
        })


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("binary", type=Path)
    parser.add_argument("--copies", type=int, default=50000)
    parser.add_argument("--storage", action="store_true", help="Include version ranking and account usage")
    parser.add_argument("--mixed", action="store_true", help="Include resolved topics and a separate active account")
    options = parser.parse_args()
    if not 1000 <= options.copies <= 250000:
        parser.error("--copies must be between 1000 and 250000")
    run(options.binary.resolve(), scenario=lambda base, tmp: benchmark(
        base, tmp, options.copies, options.storage, options.mixed
    ))
