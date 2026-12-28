import { createInstance } from "i18next";
import { createRoot, Root } from "react-dom/client";
import { act } from "react-dom/test-utils";
import { I18nextProvider } from "react-i18next";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import application from "../../../../public/locales/en-US/application.json";
import zhApplication from "../../../../public/locales/zh-CN/application.json";
import { FileResponse, FileType } from "../../../api/explorer";
import type { StorageUsage } from "../../../api/workspace";
import StorageSummary from "../../Frame/NavBar/StorageSummary";
import StorageSetting from "./StorageSetting";

const mocks = vi.hoisted(() => ({
  account: "alice",
  quota: { accountId: "alice", status: "ready", data: { used: 987, total: 1024 } },
  list: vi.fn(),
  item: vi.fn(),
  navigate: vi.fn(),
  analysis: vi.fn(),
  refresh: vi.fn(),
  config: vi.fn(),
  dispatch: (action: unknown) => action,
}));
vi.mock("../../../redux/hooks", () => ({
  useAppDispatch: () => mocks.dispatch,
  useAppSelector: (read: (state: unknown) => unknown) => read({ fileManager: [{ capacity: mocks.quota }] }),
}));
vi.mock("../../../api/workspace", () => ({
  getWorkspace: mocks.list,
  getWorkspaceItem: mocks.item,
  getStorageUsage: mocks.analysis,
}));
vi.mock("../../../redux/thunks/filemanager", () => ({
  navigateFromWorkspace: mocks.navigate,
  updateUserCapacity: mocks.refresh,
}));
vi.mock("../../../redux/thunks/site", () => ({ loadSiteConfig: mocks.config }));
vi.mock("../../../hooks/useNavigation", () => ({ defaultTrashPath: "cloudreve://trash" }));
vi.mock("../../../session", () => ({
  default: { currentLoginOrNull: () => (mocks.account ? { user: { id: mocks.account } } : null) },
}));
vi.mock("../../../util", () => ({ sizeToString: (n: number) => n + " B" }));
vi.mock("../../FileManager/Explorer/FileIcon", () => ({ default: () => null }));

const file: FileResponse = {
  id: "number-1",
  name: "Report.txt",
  owned: true,
  type: FileType.file,
  path: "cloudreve://my/Quarter%201/Report.txt",
  created_at: "",
  updated_at: "",
  size: 15,
  history_count: 2,
  history_bytes: 420,
};
const empty = {
  ...file,
  id: "number-2",
  name: "Empty",
  path: "cloudreve://my/Empty",
  size: 0,
  history_count: 0,
  history_bytes: 0,
};
const page = (files: FileResponse[], next_token?: string) => ({ files, pagination: { next_token } });
const usage: StorageUsage = { current_bytes: 20, history_bytes: 456, history_count: 3, auxiliary_bytes: 22 };
let root: Root;
let host: HTMLDivElement;
const advance = async (ms = 1) =>
  act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });

async function mount(lng = "en", settings = true) {
  const i18n = createInstance();
  await i18n.init({
    lng,
    defaultNS: "application",
    resources: { en: { application }, zh: { application: zhApplication } },
  });
  await act(async () => {
    root.render(
      <I18nextProvider i18n={i18n}>
        <MemoryRouter future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
          <StorageSummary />
          {settings && <StorageSetting />}
        </MemoryRouter>
      </I18nextProvider>,
    );
  });
  await advance();
}

function button(name: string) {
  const match = [...host.querySelectorAll("button")].find(
    (item) => (item.getAttribute("aria-label") ?? item.textContent) === name,
  );
  if (!match) throw new Error("Missing button: " + name);
  return match;
}
const click = (name: string) => act(async () => button(name).click());
const search = (value: string) =>
  act(async () => {
    const input = host.querySelector("input")!;
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });

beforeEach(() => {
  vi.useFakeTimers();
  for (const mock of Object.values(mocks)) {
    if (vi.isMockFunction(mock)) mock.mockReset();
  }
  mocks.account = "alice";
  mocks.quota = { accountId: "alice", status: "ready", data: { used: 987, total: 1024 } };
  mocks.list.mockResolvedValue(page([file, empty]));
  mocks.item.mockResolvedValue(file);
  mocks.analysis.mockResolvedValue(usage);
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.useRealTimers();
});

describe("storage settings", () => {
  it("links from the drawer without preloading either ranking or the analysis", async () => {
    await mount("zh", false);
    expect(host.querySelector('a[aria-label="存储空间"]')?.getAttribute("href")).toBe("/settings?tab=storage");
    expect(mocks.list).not.toHaveBeenCalled();
    expect(mocks.analysis).not.toHaveBeenCalled();
    expect(mocks.config).not.toHaveBeenCalled();
  });

  it.each([
    [5, 10, 50],
    [5, 4, 100],
    [5, 0, 0],
    [0, 0, 0],
  ])("keeps the drawer and quota progress aligned for %d/%d", async (used, total, percent) => {
    mocks.quota.data = { used, total };
    await mount("zh");
    const bars = [...host.querySelectorAll('[role="progressbar"]')];
    expect(bars.map((bar) => bar.getAttribute("aria-label"))).toEqual(["存储空间", "容量配额"]);
    expect(bars.map((bar) => bar.getAttribute("aria-valuenow"))).toEqual([String(percent), String(percent)]);
    expect(host.textContent?.includes("已用空间超过容量配额")).toBe(used > total);
    expect(host.querySelector('a[href^="/home"]')?.getAttribute("href")).toBe("/home?path=cloudreve%3A%2F%2Ftrash");
    expect(button("查看详情 Report.txt")).toBeTruthy();
    expect(button("管理版本 Report.txt")).toBeTruthy();
  });

  it("shows size, count, decoded parent and empty files, then analyzes only on demand", async () => {
    let finish!: (value: typeof usage) => void;
    mocks.analysis.mockReturnValueOnce(new Promise((resolve) => (finish = resolve)));
    await mount();
    expect(mocks.list).toHaveBeenCalledExactlyOnceWith("largest", "", undefined, expect.any(AbortSignal));
    expect(mocks.analysis).not.toHaveBeenCalled();
    expect(host.textContent).toContain("Quarter 1");
    expect(host.textContent).toContain("Previous versions (2)");
    expect(host.textContent).toContain("420 B");
    expect(host.textContent).toContain("Empty");
    expect(host.querySelector("dl")).toBeNull();
    await click("Analyze usage");
    expect(mocks.analysis).toHaveBeenCalledOnce();
    const loading = host.querySelector('[role="progressbar"][aria-label="Analyze usage"]');
    expect(loading?.querySelector("circle")).toBeTruthy();
    expect(loading?.hasAttribute("aria-valuenow")).toBe(false);
    await act(async () => finish(usage));
    expect(host.contains(loading)).toBe(false);
    expect([...host.querySelectorAll("dd")].map((e) => e.textContent)).toEqual(["20 B", "456 B", "22 B", "3"]);
    expect(mocks.list).toHaveBeenCalledOnce();
    await click("Refresh analysis");
    expect(mocks.analysis).toHaveBeenCalledTimes(2);
  });

  it("keeps zero-byte versions in their own ranking and never carries over a cursor", async () => {
    mocks.list
      .mockResolvedValueOnce(page([file], "first"))
      .mockResolvedValueOnce(page([file], "filtered"))
      .mockResolvedValueOnce(page([{ ...file, history_bytes: 0 }, empty], "versions"))
      .mockResolvedValueOnce(page([file]));
    await mount();
    await search(" report ");
    await advance(249);
    expect(mocks.list).toHaveBeenCalledOnce();
    await advance(1);
    expect(mocks.list).toHaveBeenLastCalledWith("largest", "report", undefined, expect.any(AbortSignal));
    await click("Previous versions");
    await advance();
    expect(mocks.list).toHaveBeenLastCalledWith("versions", "report", undefined, expect.any(AbortSignal));
    expect(host.querySelector("input")?.value).toBe(" report ");
    expect(host.textContent).not.toContain("Empty");
    expect(host.textContent).toContain("Previous versions (2)0 B");
    await click("Load more");
    await advance();
    expect(mocks.list).toHaveBeenLastCalledWith("versions", "report", "versions", expect.any(AbortSignal));
    expect(host.querySelectorAll("li")).toHaveLength(1);
  });

  it("continues after an entirely hidden page and retries its cursor without losing prior rows", async () => {
    mocks.list
      .mockResolvedValueOnce(
        page(
          [
            { ...file, owned: false },
            { ...file, type: FileType.folder },
          ],
          "more",
        ),
      )
      .mockResolvedValueOnce(page([file], "retry"))
      .mockRejectedValueOnce(new Error("network"));
    await mount();
    expect(host.textContent).not.toContain("No files yet");
    await click("Load more");
    await advance();
    await click("Load more");
    await advance();
    expect(host.textContent).toContain(file.name);
    await click("Retry");
    await advance();
    expect(mocks.list).toHaveBeenLastCalledWith("largest", "", "retry", expect.any(AbortSignal));
    expect(host.querySelectorAll("li")).toHaveLength(2);
  });

  it.each([
    ["View details for", "details"],
    ["Go to parent folder", "locate"],
    ["Manage versions", "versions"],
  ])("resolves the current personal file by ID for %s", async (buttonName, action) => {
    const current = {
      ...file,
      name: "Renamed.txt",
      path: "cloudreve://my/New/Renamed.txt",
      history_count: undefined,
      history_bytes: undefined,
    };
    mocks.item.mockResolvedValueOnce(current);
    await mount();
    await click(buttonName + " " + file.name);
    expect(mocks.item).toHaveBeenCalledExactlyOnceWith(file.id, expect.any(AbortSignal));
    expect(mocks.navigate).toHaveBeenCalledExactlyOnceWith(current, action);
  });

  it("rejects replaced, inaccessible and unrelated targets", async () => {
    mocks.item
      .mockResolvedValueOnce(empty)
      .mockResolvedValueOnce({ ...file, path: "cloudreve://share/Report.txt" })
      .mockRejectedValueOnce(new Error("network"));
    await mount();
    for (let i = 0; i < 3; i++) {
      await click("Manage versions Report.txt");
      expect(host.textContent).toContain("This item has moved");
    }
    expect(mocks.navigate).not.toHaveBeenCalled();
  });

  it("drops a pending lookup when changing view and drops a late page on the next change", async () => {
    let finish!: (file: FileResponse) => void;
    let more!: (value: ReturnType<typeof page>) => void;
    mocks.item.mockReturnValueOnce(new Promise((resolve) => (finish = resolve)));
    mocks.list
      .mockResolvedValueOnce(page([file]))
      .mockReturnValueOnce(new Promise((resolve) => (more = resolve)))
      .mockResolvedValueOnce(page([]));
    await mount();
    await click("View details for Report.txt");
    await click("Previous versions");
    await advance();
    await click("Large files");
    await advance();
    await act(async () => {
      finish(file);
      more(page([file]));
    });
    expect(mocks.navigate).not.toHaveBeenCalled();
    expect(host.textContent).not.toContain(file.name);
    expect(host.textContent).toContain("No files yet");
  });

  it("rejects old account quota, rows and analysis results after a switch", async () => {
    let finish!: (value: StorageUsage) => void;
    let more!: (value: ReturnType<typeof page>) => void;
    mocks.analysis.mockReturnValueOnce(new Promise((resolve) => (finish = resolve)));
    mocks.list.mockReturnValueOnce(new Promise((resolve) => (more = resolve))).mockResolvedValueOnce(page([]));
    await mount();
    expect(host.textContent).toContain("987 B");
    await click("Analyze usage");
    mocks.account = "bob";
    await mount();
    await act(async () => {
      finish(usage);
      more(page([file]));
    });
    expect(host.textContent).not.toContain("987 B");
    expect(host.textContent).not.toContain(file.name);
    expect(host.querySelector("dl")).toBeNull();
    expect(mocks.analysis.mock.calls[0][0].aborted).toBe(true);
    expect(mocks.list.mock.calls[0][3].aborted).toBe(true);
  });

  it("keeps the file list usable when analysis fails and rejects incomplete numbers", async () => {
    mocks.analysis.mockResolvedValueOnce({ current_bytes: 0 }).mockRejectedValueOnce(new Error("offline"));
    await mount();
    await click("Analyze usage");
    expect(host.textContent).toContain("Couldn’t analyze usage");
    expect(host.querySelector("dl")).toBeNull();
    await click("Retry");
    expect(host.textContent).toContain(file.name);
    await click("Retry");
    expect(host.querySelectorAll("dd")).toHaveLength(4);
  });

  it("reports missing version metadata as an error instead of inventing a zero", async () => {
    mocks.list.mockResolvedValueOnce(page([{ ...file, history_count: undefined }])).mockResolvedValueOnce(page([]));
    await mount();
    expect(host.textContent).toContain("Couldn’t load the files");
    await click("Previous versions");
    await advance();
    expect(host.textContent).toContain("No previous versions");
  });

  it("does not request personal data without a session", async () => {
    mocks.account = "";
    await mount();
    expect(mocks.list).not.toHaveBeenCalled();
    expect(mocks.analysis).not.toHaveBeenCalled();
    expect(mocks.refresh).not.toHaveBeenCalled();
    expect(host.textContent).not.toContain("987 B");
  });
});
