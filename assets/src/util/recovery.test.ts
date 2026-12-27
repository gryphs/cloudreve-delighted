import { describe, expect, it } from "vitest";
import { FileResponse, FileType, Metadata } from "../api/explorer";
import {
  canRestoreHere,
  deleteRequest,
  deletionReceipts,
  ownTrashFiles,
  remainingReceipts,
  validRecoveryBatch,
} from "./recovery";

const file: FileResponse = {
  id: "A",
  path: "cloudreve://my/a/Report.txt",
  owned: true,
  name: "Report.txt",
  type: FileType.file,
  size: 12,
  created_at: "",
  updated_at: "",
};
const copy = { ...file, id: "B", path: "cloudreve://alice@my/b/Report.txt" };
const soft = { unlink: false, skip_soft_delete: false };
const first = { id: "A", path: "cloudreve://trash/deleted-A" };
const second = { id: "B", path: "cloudreve://trash/deleted-B" };

describe("personal deletion requests and receipts", () => {
  it("binds each URI to its own ID for soft and permanent deletion, asking only for usable reports", () => {
    expect(deleteRequest([copy, file], soft, "alice")).toEqual({
      ...soft,
      uris: [copy.path, file.path],
      file_ids: ["B", "A"],
      report: true,
    });
    const hard = { ...soft, skip_soft_delete: true };
    expect(deleteRequest([file], hard, "alice")).toEqual({ ...hard, uris: [file.path], file_ids: ["A"] });
    expect(deleteRequest([{ ...file, ...first }], hard, "alice")).toEqual({
      ...hard,
      uris: [first.path],
      file_ids: ["A"],
    });
    expect(deleteRequest([file], soft)).toEqual({ ...soft, uris: [file.path], file_ids: ["A"] });
  });

  it.each([
    "cloudreve://bob@my/other",
    "cloudreve://alice:pwd@share/a",
    "cloudreve://shared_with_me/a",
    "cloudreve://my",
    "cloudreve://my/../a",
  ])("pins the listed identity without requesting a receipt for %s", (path) => {
    expect(deleteRequest([{ ...file, path }], soft, "alice")).toEqual({ ...soft, uris: [path], file_ids: ["A"] });
  });

  it("requires a real, unique personal receipt and never guesses a path after a rollback or missing report", () => {
    expect(deletionReceipts([file], undefined, "alice")).toEqual([]);
    expect(deletionReceipts([file], { trashed: [] }, "alice")).toEqual([]);
    expect(
      deletionReceipts(
        [file, copy],
        {
          trashed: [
            { ...second, path: "cloudreve://bob@trash/invalid" },
            { ...second, path: "cloudreve://trash/name?query=invalid" },
            { ...first, path: "cloudreve://trash/%2e%2e" },
            { ...first, path: "cloudreve://trash/no/nested" },
            { ...first, path: "cloudreve://my/Report.txt" },
            { ...first, id: "not-selected" },
            first,
            { ...first, id: "B" },
            second,
            first,
          ],
        },
        "alice",
      ),
    ).toEqual([first, second]);
    expect(deletionReceipts([{ ...file, owned: false }], { trashed: [first] }, "alice")).toEqual([]);
    expect(deletionReceipts([copy], { trashed: [second] }, "bob")).toEqual([]);
  });

  it("uses only exact matching trash URIs from this request for partial results", () => {
    expect(
      remainingReceipts([first, second], { restored: [second.path, second.path, "cloudreve://trash/elsewhere"] }),
    ).toEqual([first]);
    expect(remainingReceipts([first], undefined)).toBeUndefined();
    expect(remainingReceipts([first], { restored: [] })).toEqual([first]);
    expect(ownTrashFiles([{ ...file, ...first }], "alice")).toBe(true);
    expect(ownTrashFiles([{ ...file, ...first, owned: false }], "alice")).toBe(false);
    expect(validRecoveryBatch({ accountId: "alice", session: 0, entries: [first, second] })).toBe(true);
    expect(validRecoveryBatch({ accountId: "alice", session: 0, entries: [first, first] })).toBe(false);
    expect(validRecoveryBatch({ accountId: "alice", session: 0, entries: [file] })).toBe(false);
  });

  it("requires an existing personal folder, including the root, and excludes linked destinations", () => {
    const folder = { ...file, type: FileType.folder, path: "cloudreve://my/" };
    expect(canRestoreHere("cloudreve://my", folder, "alice")).toBe(true);
    expect(canRestoreHere("cloudreve://alice@my", folder, "alice")).toBe(true);
    expect(canRestoreHere("cloudreve://my", undefined, "alice")).toBe(false);
    for (const path of [
      "cloudreve://trash/d",
      "cloudreve://bob@my/d",
      "cloudreve://abc@share/d",
      "cloudreve://my/d?a=1",
      "cloudreve://my/%2F",
    ]) {
      expect(canRestoreHere(path, { ...folder, path }, "alice")).toBe(false);
    }
    expect(canRestoreHere(file.path, file, "alice")).toBe(false);
    expect(
      canRestoreHere(
        folder.path,
        { ...folder, metadata: { [Metadata.share_redirect]: "cloudreve://link@share" } },
        "alice",
      ),
    ).toBe(false);
    expect(canRestoreHere("cloudreve://my/other", folder, "alice")).toBe(false);
  });
});
