import { createInstance } from "i18next";
import { createRoot, Root } from "react-dom/client";
import { act } from "react-dom/test-utils";
import { I18nextProvider } from "react-i18next";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import application from "../../../../public/locales/en-US/application.json";
import common from "../../../../public/locales/en-US/common.json";
import zhApplication from "../../../../public/locales/zh-CN/application.json";
import zhCommon from "../../../../public/locales/zh-CN/common.json";
import { FileResponse, FileType } from "../../../api/explorer.ts";
import type { ReceivedShare } from "../../../api/workspace.ts";
import { publishFileChanges } from "../../../hooks/useFileChanges.ts";
import { Workspace } from "./Workspace.tsx";

const mocks = vi.hoisted(() => ({
  account: "alice",
  list: vi.fn(),
  received: vi.fn(),
  item: vi.fn(),
  update: vi.fn(),
  clear: vi.fn(),
  confirm: vi.fn(),
  navigate: vi.fn(),
  star: vi.fn(),
  notify: vi.fn(),
  config: vi.fn(),
  dispatch: (action: unknown) => action,
}));
vi.mock("../../../redux/hooks.ts", () => ({ useAppDispatch: () => mocks.dispatch }));
vi.mock("../../../api/workspace.ts", () => ({
  getWorkspace: mocks.list,
  getReceivedShares: mocks.received,
  getWorkspaceItem: mocks.item,
  updateWorkspace: mocks.update,
  clearWorkspaceRecent: mocks.clear,
}));
vi.mock("../../../redux/thunks/filemanager.ts", () => ({ navigateFromWorkspace: mocks.navigate }));
vi.mock("../../../redux/thunks/workspace.ts", () => ({ setStarred: mocks.star }));
vi.mock("../../../redux/thunks/site.ts", () => ({ loadSiteConfig: mocks.config }));
vi.mock("../../../redux/thunks/dialog.ts", () => ({ confirmOperation: mocks.confirm }));
vi.mock("../../../session", () => ({
  default: { currentLoginOrNull: () => (mocks.account ? { user: { id: mocks.account } } : null) },
}));
vi.mock("../../../router/PageTitle.tsx", () => ({ default: () => null }));
vi.mock("../../Common/TimeBadge.tsx", () => ({ default: ({ datetime }: { datetime: string }) => datetime }));
vi.mock("../../FileManager/Explorer/FileIcon.tsx", () => ({ default: () => null }));
vi.mock("../../FileManager/Explorer/FileTypeIcon.tsx", () => ({
  default: ({ name }: { name: string }) => <span data-file-icon={name} />,
}));
vi.mock("notistack", () => ({ enqueueSnackbar: mocks.notify }));

const report: FileResponse = {
  id: "1",
  name: "Report.txt",
  type: FileType.file,
  path: "cloudreve://my/Quarter%201/Report.txt",
  owned: true,
  opened_at: "2026-03-04T00:00:00Z",
  created_at: "",
  updated_at: "",
  size: 12,
};
const folder: FileResponse = {
  ...report,
  id: "2",
  name: "Archive",
  type: FileType.folder,
  path: "cloudreve://my/Archive",
  starred: true,
  starred_at: "2026-01-19T00:00:00Z",
};
const page = (files: FileResponse[], next_token?: string) => ({ files, pagination: { next_token } });
const direct: ReceivedShare = {
  id: "AbC",
  name: "Budget.xls",
  source_type: FileType.file,
  created_at: "2026-03-04T00:00:00Z",
  owner: { id: "bob", nickname: "Bob" },
  access_mask: 5,
  via: "user",
  price: 18,
};
const locked: ReceivedShare = {
  ...direct,
  id: "Locked",
  name: "Hidden.xls",
  price: 98765,
  access_mask: 1,
  via: "group",
  password_protected: true,
};
const received = (shares: ReceivedShare[], next_token?: string) => ({ shares, pagination: { next_token } });
const advance = async (ms = 1) =>
  act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
let root: Root;
let host: HTMLDivElement;

async function mount(path = "/workspace", lng = "en") {
  const i18n = createInstance();
  await i18n.init({
    lng,
    defaultNS: "application",
    resources: { en: { application, common }, zh: { application: zhApplication, common: zhCommon } },
  });
  await act(async () => {
    root.render(
      <I18nextProvider i18n={i18n}>
        <MemoryRouter initialEntries={[path]} future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
          <Routes>
            <Route path="/workspace" element={<Workspace />} />
            <Route path="/session" element={<div>Login</div>} />
          </Routes>
        </MemoryRouter>
      </I18nextProvider>,
    );
  });
  await advance();
}

function button(name: string) {
  const match = [...host.querySelectorAll("button")].find(
    (el) => (el.getAttribute("aria-label") ?? el.textContent) === name,
  );
  if (!match) throw new Error("Missing button: " + name);
  return match;
}

const click = (element: HTMLElement) => act(async () => element.click());
const check = (name: string) => host.querySelector<HTMLInputElement>(`[type=checkbox][aria-label="${name}"]`)!;
const filter = () => host.querySelector<HTMLInputElement>("[type=text]")!;
async function search(query: string) {
  await act(async () => {
    const input = filter();
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, query);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

beforeEach(() => {
  vi.useFakeTimers();
  for (const mock of Object.values(mocks)) {
    if (vi.isMockFunction(mock)) mock.mockReset();
  }
  mocks.account = "alice";
  mocks.list.mockResolvedValue(page([report, folder]));
  mocks.received.mockResolvedValue(received([direct, locked]));
  mocks.star.mockResolvedValue(true);
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.useRealTimers();
});

describe("personal workspace", () => {
  it("reconciles live pages by ID and keeps only selections that still exist", async () => {
    mocks.list.mockResolvedValueOnce(page([report], "old")).mockResolvedValueOnce(page([folder]));
    await mount();
    await click(button("Load more"));
    await advance();
    await click(check("Select loaded items"));
    const renamed = { ...report, name: "Revised.txt", path: "cloudreve://my/Revised.txt" };
    const replacement = { ...folder, id: "replacement" };
    mocks.list.mockResolvedValueOnce(page([renamed], "fresh")).mockResolvedValueOnce(page([replacement]));
    await act(async () => publishFileChanges([{ kind: "files" }]));
    expect(mocks.list.mock.calls.map((call) => call[2])).toEqual([undefined, "old", undefined, "fresh"]);
    expect(check("Select Revised.txt").checked).toBe(true);
    expect(check("Select Archive").checked).toBe(false);
    expect(mocks.notify).not.toHaveBeenCalled();
  });

  it("drops revoked grants from the received page without visiting a share", async () => {
    await mount("/workspace?view=shared");
    expect(host.textContent).toContain(direct.name);
    mocks.received.mockResolvedValueOnce(received([locked]));
    await act(async () => publishFileChanges([{ kind: "received" }]));
    expect(host.textContent).not.toContain(direct.name);
    expect(host.textContent).not.toContain(locked.name);
    expect(mocks.navigate).not.toHaveBeenCalled();
  });

  it("redirects guests without requesting names or preferences", async () => {
    mocks.account = "";
    await mount("/workspace?view=starred");
    expect(host.textContent).toBe("Login");
    expect(mocks.list).not.toHaveBeenCalled();
    expect(mocks.config).not.toHaveBeenCalled();
  });

  it("allows continuation after an entirely hidden page and retries the failed cursor", async () => {
    mocks.list.mockResolvedValueOnce(page([], "continue")).mockRejectedValueOnce(new Error("offline"));
    await mount();
    expect(host.textContent).not.toContain("No recent items");
    await click(button("Load more"));
    await advance();
    expect(host.textContent).toContain(application.workspace.loadError);
    await click(button("Retry"));
    await advance();
    expect(mocks.list.mock.calls.map((call) => call[2])).toEqual([undefined, "continue", "continue"]);
    expect(host.querySelectorAll("li")).toHaveLength(2);
    expect(host.textContent).toContain("My Files / Quarter 1");
    expect(host.textContent).toContain(report.opened_at);
  });

  it("retains mixed selections on failure and clears them after a confirmed write", async () => {
    mocks.star.mockRejectedValueOnce(new Error("offline"));
    await mount();
    await click(check("Select loaded items"));
    await click(button("Add star"));
    expect(check("Select Report.txt").checked).toBe(true);
    expect(mocks.notify).not.toHaveBeenCalled();
    await click(button("Add star"));
    expect(mocks.star).toHaveBeenLastCalledWith([report, folder], true);
    expect(button("Remove star Report.txt").getAttribute("aria-pressed")).toBe("true");
    expect(check("Select loaded items").checked).toBe(false);
    await click(check("Select Archive"));
    await click(button("Remove from Recent"));
    expect(mocks.update).toHaveBeenCalledExactlyOnceWith([folder.id], { opened: false });
    expect(host.textContent).not.toContain(folder.name);
    expect(host.textContent).toContain(report.name);
  });

  it("requires confirmation to clear history and leaves starred entries accessible", async () => {
    mocks.confirm.mockRejectedValueOnce(new Error("cancel"));
    await mount();
    await click(button("Clear recent history"));
    expect(mocks.clear).not.toHaveBeenCalled();
    await click(button("Clear recent history"));
    expect(mocks.confirm).toHaveBeenCalledWith(application.workspace.confirmClear);
    expect(mocks.clear).toHaveBeenCalledOnce();
    expect(host.textContent).toContain("No recent items");
    mocks.list.mockResolvedValueOnce(page([folder]));
    await click(button("Starred"));
    await advance();
    expect(mocks.list).toHaveBeenLastCalledWith("starred", "", undefined, expect.any(AbortSignal));
    expect(host.textContent).toContain(folder.starred_at);
    await click(button("Remove star Archive"));
    expect(mocks.star).toHaveBeenCalledExactlyOnceWith([folder], false);
    expect(host.textContent).toContain("No starred items");
  });

  it("uses the current ID and path before opening or locating and rejects unavailable replacements", async () => {
    const renamed = { ...report, name: "New.txt", path: "cloudreve://my/New.txt" };
    mocks.item.mockResolvedValueOnce({ ...report, id: "new" }).mockResolvedValueOnce({ ...report, owned: false });
    mocks.item.mockResolvedValue(renamed);
    await mount();
    await click(button("Open Report.txt"));
    await click(button("Open Report.txt"));
    expect(mocks.navigate).not.toHaveBeenCalled();
    expect(host.textContent).toContain(application.workspace.unavailable);
    await click(button("Open Report.txt"));
    expect(mocks.navigate).toHaveBeenCalledWith(renamed, "open");
    await click(button("Go to parent folder Report.txt · My Files / Quarter 1"));
    expect(mocks.navigate).toHaveBeenLastCalledWith(renamed, "locate");
  });

  it("ignores stale requests after input changes and resets a Chinese filter via Escape", async () => {
    let finish!: (value: ReturnType<typeof page>) => void;
    mocks.list.mockReturnValueOnce(new Promise((resolve) => (finish = resolve))).mockResolvedValueOnce(page([]));
    await mount("/workspace", "zh");
    await search("账单");
    await advance(100);
    await search("  预算  ");
    await advance(251);
    expect(mocks.list).toHaveBeenCalledTimes(2);
    expect(mocks.list).toHaveBeenLastCalledWith("recent", "预算", undefined, expect.any(AbortSignal));
    expect(mocks.list.mock.calls[0][3].aborted).toBe(true);
    await act(async () => finish(page([report])));
    expect(host.textContent).toContain(zhApplication.workspace.noMatches);
    expect(host.textContent).not.toContain(report.name);
    await act(async () => {
      filter().dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    });
    await advance();
    expect(filter().value).toBe("");
    expect(button("打开 Report.txt").disabled).toBe(false);
  });

  it("drops pending opens after an account switch", async () => {
    mocks.item.mockImplementationOnce(async () => {
      mocks.account = "bob";
      return report;
    });
    await mount();
    await click(button("Open Report.txt"));
    expect(mocks.navigate).not.toHaveBeenCalled();
  });
});

describe("open reviews", () => {
  const active = { ...report, open_threads: 3, last_thread_at: "2026-03-19T14:40:00Z" };
  const archive = { ...folder, open_threads: 1, last_thread_at: "2026-03-19T13:00:00Z" };

  it("shows owner summaries, filters resolved or foreign rows, and only requests details on demand", async () => {
    mocks.list.mockResolvedValueOnce(
      page([
        active,
        archive,
        { ...active, id: "resolved", open_threads: 0 },
        { ...active, id: "foreign", owned: false },
      ]),
    );
    await mount("/workspace?view=reviews");
    expect(button("Reviews").getAttribute("aria-selected")).toBe("true");
    expect(mocks.list).toHaveBeenCalledExactlyOnceWith("reviews", "", undefined, expect.any(AbortSignal));
    expect(host.querySelectorAll("li")).toHaveLength(2);
    expect(host.textContent).toContain("Open threads · 3");
    expect(host.textContent).toContain("Open threads · 1");
    expect(host.textContent).toContain("Last activity · " + active.last_thread_at);
    expect(host.textContent).not.toContain(folder.starred_at);
    expect(host.textContent).toContain("My Files / Quarter 1");
    expect(mocks.item).not.toHaveBeenCalled();
    expect(mocks.received).not.toHaveBeenCalled();
    const renamed = { ...folder, name: "Budget", path: "cloudreve://my/Current/Budget" };
    mocks.item.mockResolvedValueOnce(report).mockResolvedValue(renamed);
    await click(button("Open discussion for Report.txt"));
    expect(mocks.navigate).toHaveBeenCalledWith(report, "discussion");
    await click(button("Open discussion for Archive"));
    expect(mocks.navigate).toHaveBeenLastCalledWith(renamed, "discussion");
    await click(button("Go to parent folder Archive · My Files"));
    expect(mocks.navigate).toHaveBeenLastCalledWith(renamed, "locate");
    expect(mocks.update).not.toHaveBeenCalled();
  });

  it("distinguishes equally named review targets by accessible location and stable ID", async () => {
    const other = { ...active, id: "another", path: "cloudreve://my/Quarter%202/Report.txt", open_threads: 7 };
    mocks.list.mockResolvedValueOnce(page([active, other]));
    mocks.item.mockResolvedValueOnce(other);
    await mount("/workspace?view=reviews");
    const buttons = host.querySelectorAll<HTMLButtonElement>('[aria-label="Open discussion for Report.txt"]');
    expect(buttons).toHaveLength(2);
    const description = buttons[1]
      .getAttribute("aria-describedby")!
      .split(" ")
      .map((id) => document.getElementById(id)?.textContent);
    expect(description[0]).toBe("My Files / Quarter 2");
    expect(description[1]).toContain("Open threads · 7");
    await click(buttons[1]);
    expect(mocks.item).toHaveBeenCalledExactlyOnceWith(other.id, expect.any(AbortSignal));
    expect(mocks.navigate).toHaveBeenCalledExactlyOnceWith(other, "discussion");
  });

  it("follows a filtered review cursor, retries without duplicates, and refreshes the resolved queue", async () => {
    mocks.list
      .mockResolvedValueOnce(page([active]))
      .mockResolvedValueOnce(page([active], "next"))
      .mockRejectedValueOnce(new Error("network"))
      .mockResolvedValueOnce(page([active, archive]))
      .mockResolvedValueOnce(page([]));
    await mount("/workspace?view=reviews");
    await search("  r  ");
    await advance(251);
    expect(mocks.list).toHaveBeenLastCalledWith("reviews", "r", undefined, expect.any(AbortSignal));
    await click(button("Load more"));
    await advance();
    expect(host.textContent).toContain(application.workspace.loadError);
    expect(host.textContent).toContain(report.name);
    await click(button("Retry"));
    await advance();
    expect(mocks.list).toHaveBeenLastCalledWith("reviews", "r", "next", expect.any(AbortSignal));
    expect(host.querySelectorAll("li")).toHaveLength(2);
    await click(button(application.workspace.clearFilter));
    await advance();
    expect(host.textContent).toContain(application.workspace.emptyReviews);
  });

  it("supports the Chinese tab and never navigates on a failed or obsolete ID lookup", async () => {
    await mount("/workspace", "zh");
    mocks.list.mockResolvedValueOnce(page([active]));
    await click(button("待处理"));
    await advance();
    expect(host.textContent).toContain("3 个未解决话题");
    mocks.item.mockRejectedValueOnce(new Error("offline"));
    await click(button("查看讨论 Report.txt"));
    expect(host.textContent).toContain(zhApplication.workspace.unavailable);
    let finish!: (value: FileResponse) => void;
    mocks.item.mockReturnValueOnce(new Promise((resolve) => (finish = resolve)));
    await click(button("查看讨论 Report.txt"));
    await click(button(zhApplication.workspace.starred));
    await act(async () => finish(report));
    expect(mocks.item.mock.calls[1][1].aborted).toBe(true);
    expect(mocks.navigate).not.toHaveBeenCalled();
  });
});

describe("received shares", () => {
  it("uses only the received list and links directly to the existing share flow", async () => {
    await mount("/workspace?view=shared");
    expect(mocks.received).toHaveBeenCalledExactlyOnceWith("", undefined, expect.any(AbortSignal));
    expect(mocks.list).not.toHaveBeenCalled();
    expect(mocks.item).not.toHaveBeenCalled();
    expect(mocks.update).not.toHaveBeenCalled();
    expect(host.querySelectorAll("li")).toHaveLength(2);
    const shared = host.querySelector('a[href="/s/AbC"]')!;
    expect(shared.textContent).toContain("Budget.xls");
    expect(shared.textContent).toContain("Shared by Bob");
    expect(shared.textContent).toContain("Directly with you");
    expect(shared.textContent).toContain("View · Modify");
    expect(shared.textContent).toContain("18 points");
    const descriptions = shared
      .getAttribute("aria-describedby")!
      .split(" ")
      .map((id) => document.getElementById(id)?.textContent);
    expect(descriptions[0]).toContain("18 points");
    expect(descriptions[1]).toContain(direct.created_at);
    expect(host.querySelector('a[href="/s/Locked"]')!.textContent).toContain("Via your group");
    expect(host.innerHTML).not.toContain("Hidden.xls");
    expect(host.innerHTML).not.toContain("98765");
    expect(host.textContent).toContain("Password-protected share");
    expect(host.querySelectorAll("[data-file-icon]")).toHaveLength(1);
    expect(host.querySelector('a[href="/home?path=cloudreve%3A%2F%2Fshared_with_me"]')!.textContent).toBe(
      "Saved shortcuts",
    );
  });

  it("never lists denied, self-owned or general links as targeted grants", async () => {
    mocks.received.mockResolvedValueOnce(
      received(
        [
          { ...direct, id: "denied", access_mask: 0 },
          { ...direct, id: "self", owner: { id: "alice", nickname: "Alice" } },
          { ...direct, id: "public", via: "everyone" as ReceivedShare["via"] },
        ],
        "next",
      ),
    );
    await mount("/workspace?view=shared");
    expect(host.textContent).not.toContain("No shares received");
    expect(host.querySelectorAll('a[href^="/s/"]')).toHaveLength(0);
    await click(button("Load more"));
    await advance();
    expect(mocks.received).toHaveBeenLastCalledWith("", "next", expect.any(AbortSignal));
    expect(host.querySelectorAll('a[href^="/s/"]')).toHaveLength(2);
  });

  it("excludes protected names when filtering and resets the query on tab changes", async () => {
    await mount("/workspace", "zh");
    await click(button(zhApplication.workspace.shared));
    await advance();
    expect(host.textContent).toContain(zhApplication.workspace.protectedShare);
    await search(" Budget ");
    await advance(251);
    expect(mocks.received).toHaveBeenLastCalledWith("Budget", undefined, expect.any(AbortSignal));
    expect(host.textContent).not.toContain(zhApplication.workspace.protectedShare);
    await click(button(zhApplication.workspace.starred));
    await advance();
    expect(filter().value).toBe("");
    expect(host.textContent).not.toContain("Budget.xls");
    expect(mocks.list).toHaveBeenLastCalledWith("starred", "", undefined, expect.any(AbortSignal));
  });

  it("does not fetch incoming shares for a guest", async () => {
    mocks.account = "";
    await mount("/workspace?view=shared");
    expect(host.textContent).toBe("Login");
    expect(mocks.received).not.toHaveBeenCalled();
  });
});
