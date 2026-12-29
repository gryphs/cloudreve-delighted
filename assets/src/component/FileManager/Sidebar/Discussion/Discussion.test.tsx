import { createInstance } from "i18next";
import { createRoot, Root } from "react-dom/client";
import { act } from "react-dom/test-utils";
import { I18nextProvider } from "react-i18next";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import application from "../../../../../public/locales/en-US/application.json";
import common from "../../../../../public/locales/en-US/common.json";
import type { FileComment } from "../../../../api/comments";
import { FileResponse, FileType } from "../../../../api/explorer";
import { publishFileChanges } from "../../../../hooks/useFileChanges";
import Boolset from "../../../../util/boolset";
import SidebarContent from "../SidebarContent";

const mocks = vi.hoisted(() => ({
  account: "alice",
  dispatch: (value: unknown) => value,
  list: vi.fn(),
  create: vi.fn(),
  update: vi.fn(),
  remove: vi.fn(),
  notify: vi.fn(),
}));
vi.mock("../../../../api/comments", () => ({
  listComments: mocks.list,
  createComment: mocks.create,
  updateComment: mocks.update,
  deleteComment: mocks.remove,
}));
vi.mock("../../../../redux/hooks", () => ({ useAppDispatch: () => mocks.dispatch }));
vi.mock("../../../../session", () => ({
  default: { currentLoginOrNull: () => (mocks.account ? { user: { id: mocks.account } } : null) },
}));
vi.mock("../../ContextMenu/useActionDisplayOpt.ts", () => ({ default: () => ({}) }));
vi.mock("../Details.tsx", () => ({ default: () => <div>File metadata</div> }));
vi.mock("../Header.tsx", () => ({ default: () => null }));
vi.mock("../../../Common/TimeBadge", () => ({ default: () => null }));
vi.mock("notistack", () => ({ enqueueSnackbar: mocks.notify }));

const file: FileResponse = {
  id: "A",
  path: "cloudreve://my/A.md",
  name: "A.md",
  type: FileType.file,
  size: 12,
  created_at: "",
  updated_at: "",
  owned: true,
  capability: new Boolset().set(25, true).toString(),
};
const topic: FileComment = {
  id: "thread",
  body: "<b>Compare totals</b>",
  scope: "private",
  revision: 1,
  author: { id: "alice", nickname: "Alice" },
  created_at: "",
  updated_at: "",
  can_edit: true,
  can_delete: true,
  can_reply: true,
  can_resolve: true,
};
const reply = { ...topic, id: "child", parent_id: topic.id, body: "Reviewed." };
const page = (comments: FileComment[], next_token?: string) => ({ comments, pagination: { next_token } });
const copy = application.discussion;
const i18n = createInstance();
let root: Root;
let host: HTMLDivElement;

const dialog = () => document.querySelector<HTMLElement>('[role="dialog"]')!;
const input = () => dialog().querySelector<HTMLTextAreaElement>("textarea:not([aria-hidden=true])")!;
const button = (name: string, scope: ParentNode = host) => {
  const found = [...scope.querySelectorAll("button")].find(
    (item) => (item.getAttribute("aria-label") ?? item.textContent) === name,
  );
  if (!found) throw new Error("Missing button " + name);
  return found;
};
const click = (name: string, scope?: ParentNode) => act(async () => button(name, scope).click());
const type = (value: string) =>
  act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(input(), value);
    input().dispatchEvent(new Event("input", { bubbles: true }));
  });
const sendKeys = (isComposing = false) =>
  act(async () => {
    input().dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", ctrlKey: true, bubbles: true, isComposing }));
  });
const render = (target: FileResponse = file, initialTab?: "discussion" | "details") =>
  act(async () => {
    root.render(
      <I18nextProvider i18n={i18n}>
        <SidebarContent target={target} initialTab={initialTab} setTarget={() => {}} />
      </I18nextProvider>,
    );
  });
async function open(target: FileResponse = file) {
  await render(target);
  await click("Discussion");
}

beforeEach(async () => {
  for (const mock of Object.values(mocks)) {
    if (vi.isMockFunction(mock)) mock.mockReset();
  }
  mocks.account = "alice";
  mocks.list.mockResolvedValue(page([topic]));
  mocks.create.mockResolvedValue(topic);
  mocks.update.mockResolvedValue(topic);
  mocks.remove.mockResolvedValue(undefined);
  if (!i18n.isInitialized) {
    await i18n.init({ lng: "en", defaultNS: "application", resources: { en: { application, common } } });
  }
  await import("./Discussion");
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

describe("file discussions", () => {
  it("only requests comments on an explicit tab selection by an authorized account", async () => {
    mocks.account = "";
    await render();
    expect(host.querySelector('[role="tab"]')).toBeNull();
    mocks.account = "alice";
    await render({ ...file, capability: new Boolset().set(19, true).toString() });
    expect(host.querySelector('[role="tab"]')).toBeNull();
    await render();
    expect(mocks.list).not.toHaveBeenCalled();
    await click("Discussion");
    expect(mocks.list).toHaveBeenCalledOnce();
    expect(host.textContent).toContain(copy.privateScope);
    expect(host.textContent).toContain(topic.body);
    expect(host.querySelector("b")).toBeNull();
  });

  it("opens authorized reviews directly and preserves the chosen tab when file metadata arrives", async () => {
    await render({ ...file, capability: undefined }, "discussion");
    expect(mocks.list).not.toHaveBeenCalled();
    await render(file, "discussion");
    expect(button("Discussion").getAttribute("aria-selected")).toBe("true");
    expect(host.textContent).toContain(topic.body);
    await click(application.fileManager.details);
    await render({ ...file, size: 345 }, "discussion");
    expect(button("Discussion").getAttribute("aria-selected")).toBe("false");
    expect(mocks.list).toHaveBeenCalledOnce();
    await render(file, "details");
    expect(host.textContent).not.toContain(topic.body);
  });

  it("hides private and unrelated notes on a share and never displays the link's password", async () => {
    const shared = {
      ...topic,
      id: "visible",
      scope: "shared" as const,
      share_id: "one",
      body: "Shared feedback",
      can_edit: false,
      can_delete: false,
      can_resolve: false,
    };
    mocks.list.mockResolvedValue(
      page([topic, shared, { ...shared, id: "outside", share_id: "two", body: "Other feedback" }]),
    );
    await open({ ...file, path: "cloudreve://one:passcode@share/A.md", owned: false });
    expect(host.textContent).toContain("Shared feedback");
    expect(host.textContent?.match(/Share one/g)).toHaveLength(1);
    expect(host.innerHTML).not.toContain("passcode");
    expect(host.textContent).not.toContain("Other feedback");
    expect(host.textContent).not.toContain(topic.body);
    expect(host.querySelector('[aria-label="Edit"]')).toBeNull();
    expect(host.querySelector('[aria-label="Delete"]')).toBeNull();
    expect([...host.querySelectorAll("button")].some((item) => item.textContent === "Resolve")).toBe(false);
    await click("Reply");
    expect(dialog().textContent).toContain("Share one");
    await type("Thanks");
    await click("Post", dialog());
    expect(mocks.create).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ file_id: "A", shareId: "one" }),
      "Thanks",
      "visible",
      expect.any(AbortSignal),
    );
  });

  it("preserves drafts after failures and posts exact plain text via keyboard outside IME composition", async () => {
    mocks.create.mockRejectedValueOnce(new Error("offline"));
    await open();
    await click("Start a discussion");
    expect(dialog().textContent).toContain(copy.privateScope);
    await type(" \n\t");
    expect(button("Post", dialog()).disabled).toBe(true);
    await type("a".repeat(4001));
    expect(button("Post", dialog()).disabled).toBe(true);
    const body = "  <strong>Estimate</strong>\n\nReview 📁";
    await type(body);
    await sendKeys(true);
    expect(mocks.create).not.toHaveBeenCalled();
    await sendKeys();
    expect(mocks.notify).not.toHaveBeenCalled();
    expect(dialog().textContent).toContain(copy.failed);
    expect(input().value).toBe(body);
    await click("Refresh", dialog());
    expect(input().value).toBe(body);
    await sendKeys();
    expect(mocks.create).toHaveBeenLastCalledWith(
      expect.objectContaining({ file_id: "A" }),
      body,
      undefined,
      expect.any(AbortSignal),
    );
    expect(mocks.notify).toHaveBeenCalledOnce();
    expect(dialog()).toBeNull();
  });

  it("refreshes a live topic without replacing a draft or advancing its save revision", async () => {
    await open();
    await click("Edit");
    await type("Local draft");
    const remote = { ...topic, body: "Updated from another browser", revision: 2 };
    mocks.list.mockResolvedValueOnce(page([remote]));
    await act(async () => publishFileChanges([{ kind: "discussion", root: "cloudreve://other@share" }]));
    expect(mocks.list).toHaveBeenCalledOnce();
    await act(async () => publishFileChanges([{ kind: "discussion" }]));
    expect(host.textContent).toContain(remote.body);
    expect(input().value).toBe("Local draft");
    mocks.update.mockRejectedValueOnce({ code: 409 });
    await click("Save", dialog());
    expect(mocks.update).toHaveBeenCalledWith(expect.anything(), topic, { body: "Local draft" }, expect.any(AbortSignal));
    expect(dialog().textContent).toContain(copy.conflict);
    expect(input().value).toBe("Local draft");
  });

  it("requires a manual conflict refresh and shows the latest text alongside the retained draft", async () => {
    mocks.update.mockRejectedValueOnce({ code: 409 });
    await open();
    await click("Edit");
    await type("My draft");
    await click("Save", dialog());
    expect(dialog().textContent).toContain(copy.conflict);
    expect(button("Save", dialog()).disabled).toBe(true);
    expect(mocks.notify).not.toHaveBeenCalled();
    const latest = { ...topic, body: "A concurrent edit", revision: 3 };
    mocks.list.mockResolvedValueOnce(page([latest]));
    await click("Refresh", dialog());
    expect(input().value).toBe("My draft");
    expect(dialog().textContent).toContain(latest.body);
    await click("Save", dialog());
    expect(mocks.update).toHaveBeenLastCalledWith(
      expect.anything(),
      latest,
      { body: "My draft" },
      expect.any(AbortSignal),
    );
  });

  it("paginates replies independently and retains replies after the original is removed", async () => {
    const thread = { ...topic, reply_count: 2 };
    const deleted = { ...thread, body: "", deleted: true, can_edit: false, can_delete: false };
    mocks.list
      .mockResolvedValueOnce(page([thread], "next-topic"))
      .mockResolvedValueOnce(page([deleted], "next-topic"))
      .mockResolvedValueOnce(page([reply], "next-reply"))
      .mockResolvedValueOnce(page([{ ...reply, id: "later", body: "Added later" }]));
    await open();
    await click("Delete");
    expect(mocks.remove).not.toHaveBeenCalled();
    await click("Delete", dialog());
    expect(mocks.remove).toHaveBeenCalledExactlyOnceWith(expect.anything(), thread, expect.any(AbortSignal));
    expect(host.textContent).toContain(copy.deleted);
    await click("2 replies");
    expect(host.textContent).toContain(reply.body);
    await click("Next", host.querySelector("article")!);
    expect(host.textContent).toContain("Added later");
    expect(mocks.list).toHaveBeenLastCalledWith(
      expect.anything(),
      "open",
      topic.id,
      "next-reply",
      expect.any(AbortSignal),
    );
    await click("2 replies");
    await click("Next");
    expect(mocks.list).toHaveBeenLastCalledWith(
      expect.anything(),
      "open",
      undefined,
      "next-topic",
      expect.any(AbortSignal),
    );
  });

  it("blocks replies to resolved discussions and sends versioned resolve and reopen actions", async () => {
    const closed = { ...topic, resolved: true, revision: 2 };
    await open();
    mocks.list.mockResolvedValueOnce(page([])).mockResolvedValueOnce(page([closed]));
    await click("Resolve");
    expect(mocks.update).toHaveBeenCalledWith(expect.anything(), topic, { resolved: true }, expect.any(AbortSignal));
    await click("Resolved");
    expect(mocks.list).toHaveBeenLastCalledWith(
      expect.anything(),
      "resolved",
      undefined,
      undefined,
      expect.any(AbortSignal),
    );
    expect(host.textContent).not.toContain("Reply");
    await click("Reopen");
    expect(mocks.update).toHaveBeenLastCalledWith(
      expect.anything(),
      closed,
      { resolved: false },
      expect.any(AbortSignal),
    );
  });

  it("discards out-of-order results when switching between open and resolved topics", async () => {
    let finish!: (value: ReturnType<typeof page>) => void;
    mocks.list
      .mockReturnValueOnce(new Promise((resolve) => (finish = resolve)))
      .mockResolvedValueOnce(page([{ ...topic, body: "Resolved topic", resolved: true }]));
    await open();
    await click("Resolved");
    expect(mocks.list.mock.calls[0][4].aborted).toBe(true);
    await act(async () => finish(page([topic])));
    expect(host.textContent).toContain("Resolved topic");
    expect(host.textContent).not.toContain(topic.body);
    expect(host.textContent).not.toContain("Reply");
  });

  it("suppresses duplicate submissions and ignores late writes after switching files", async () => {
    let finish!: (value: FileComment) => void;
    mocks.create.mockReturnValueOnce(new Promise((resolve) => (finish = resolve)));
    await open();
    await click("Start a discussion");
    await type("A note");
    await sendKeys();
    await sendKeys();
    expect(mocks.create).toHaveBeenCalledOnce();
    await render({ ...file, id: "B" });
    expect(mocks.create.mock.calls[0][3].aborted).toBe(true);
    await act(async () => finish(topic));
    expect(mocks.notify).not.toHaveBeenCalled();
    expect(dialog()).toBeNull();
    expect(host.textContent).not.toContain("A note");
  });

  it("keeps a conflicted draft unsendable when the refreshed topic is gone", async () => {
    mocks.update.mockRejectedValueOnce({ code: 409 });
    await open();
    await click("Edit");
    await type("Retry me");
    await click("Save", dialog());
    mocks.list.mockResolvedValueOnce(page([]));
    await click("Refresh", dialog());
    expect(button("Save", dialog()).disabled).toBe(true);
    expect(input().value).toBe("Retry me");
    expect(dialog().textContent).toContain(copy.noLongerAvailable);
    expect(mocks.update).toHaveBeenCalledOnce();
  });

  it("hides old comments immediately after a permission failure and clears drafts on account or path changes", async () => {
    mocks.update.mockRejectedValueOnce({ code: 403 });
    await open();
    await click("Edit");
    await type("Do not carry over");
    await click("Save", dialog());
    expect(dialog().textContent).toContain(copy.denied);
    expect(host.textContent).not.toContain(topic.body);
    expect(button("Save", dialog()).disabled).toBe(true);
    await render({ ...file, path: "cloudreve://my/new-name.md" });
    expect(dialog()).toBeNull();
    await click("Discussion");
    await click("Start a discussion");
    expect(input().value).toBe("");
    await type("Private draft");
    mocks.account = "bob";
    await render({ ...file, path: "cloudreve://my/new-name.md" });
    expect(dialog()).toBeNull();
    expect(document.body.textContent).not.toContain("Private draft");
  });
});
