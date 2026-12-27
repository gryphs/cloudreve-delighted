import { describe, expect, it, vi } from "vitest";
import { createComment, deleteComment, FileComment, listComments, updateComment } from "../../../../api/comments";
import { FileResponse, FileType, Metadata } from "../../../../api/explorer";
import Boolset from "../../../../util/boolset";
import { discussionTarget, inDiscussion, validBody } from "./model";

const send = vi.hoisted(() => vi.fn());
vi.mock("../../../../api/request", () => ({ send, defaultOpts: {} }));
vi.mock("../../../../session", () => ({ default: {} }));

const file: FileResponse = {
  id: "A",
  name: "A.md",
  path: "cloudreve://my/A.md",
  type: FileType.file,
  size: 23,
  created_at: "",
  updated_at: "",
  owned: true,
  capability: new Boolset().set(25, true).toString(),
};
const shared = { ...file, owned: false, path: "cloudreve://share1:Secret@share/A.md" };
const target = discussionTarget(shared, "alice")!;

describe("discussion permissions", () => {
  it("requires the independent comment capability, login and an eligible path", () => {
    expect(discussionTarget(file, "alice")).toEqual({ file_id: "A", uri: file.path, accountId: "alice" });
    expect(target.shareId).toBe("share1");
    expect(
      discussionTarget({ ...shared, type: FileType.folder, path: "cloudreve://share1@share" }, "alice"),
    ).toBeTruthy();
    expect(discussionTarget(shared)).toBeUndefined();
    for (const patch of [
      { capability: new Boolset().set(19, true).toString() },
      { path: "cloudreve://my" },
      { path: "cloudreve://trash/deleted" },
      { path: "cloudreve://other@my/A.md" },
      { owned: false },
      { metadata: { [Metadata.upload_session_id]: "pending" } },
      { metadata: { [Metadata.share_redirect]: "cloudreve://link@share/" } },
      { metadata: { [Metadata.restore_uri]: file.path } },
    ])
      expect(discussionTarget({ ...file, ...patch }, "alice")).toBeUndefined();
  });

  it("keeps private notes and other links out of a shared thread", () => {
    const thread = { id: "first", scope: "shared", share_id: "share1" } as FileComment;
    expect(inDiscussion(thread, target)).toBe(true);
    expect(inDiscussion({ ...thread, scope: "private" }, target)).toBe(false);
    expect(inDiscussion({ ...thread, share_id: "share2" }, target)).toBe(false);
    expect(inDiscussion({ ...thread, parent_id: "other" }, target, "first")).toBe(false);
    expect(inDiscussion({ ...thread, parent_id: "first" }, target, "first")).toBe(true);
  });

  it("counts Unicode characters without trimming saved text", () => {
    expect(validBody(" \n\t ")).toBe(false);
    expect(validBody("📁".repeat(4000))).toBe(true);
    expect(validBody("文".repeat(4001))).toBe(false);
  });

  it("sends credentials only in JSON, whitelists fields and supplies revisions for writes", () => {
    const version = { id: "topic", revision: 3, other: "extra" };
    listComments(target, "open", undefined, "next");
    createComment(target, " raw\n", "topic");
    updateComment(target, version, { resolved: true });
    updateComment(target, version, { body: "edited" });
    deleteComment(target, version);
    expect(send.mock.calls.map(([url, opts]) => [url, opts.method])).toEqual([
      ["/file/comments/list", "POST"],
      ["/file/comments", "PUT"],
      ["/file/comments", "PATCH"],
      ["/file/comments", "PATCH"],
      ["/file/comments", "DELETE"],
    ]);
    const ref = { file_id: "A", uri: shared.path };
    expect(send.mock.calls.map(([, opts]) => opts.data)).toEqual([
      { ...ref, status: "open", next_page_token: "next", page_size: 30 },
      { ...ref, body: " raw\n", parent_id: "topic" },
      { ...ref, id: "topic", revision: 3, resolved: true },
      { ...ref, id: "topic", revision: 3, body: "edited" },
      { ...ref, id: "topic", revision: 3 },
    ]);
    for (const [, config] of send.mock.calls) expect(config.params).toBeUndefined();
  });
});
