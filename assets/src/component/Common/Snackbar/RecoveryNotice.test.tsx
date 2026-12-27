import { createInstance } from "i18next";
import { createRoot, Root } from "react-dom/client";
import { act } from "react-dom/test-utils";
import { I18nextProvider } from "react-i18next";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import application from "../../../../public/locales/zh-CN/application.json";
import common from "../../../../public/locales/zh-CN/common.json";
import type { RecoveryResult } from "../../../redux/thunks/recovery";
import { RecoveryNotice } from "./RecoveryNotice";

const mocks = vi.hoisted(() => ({
  account: "alice",
  revision: 0,
  restore: vi.fn(),
  close: vi.fn(),
  details: vi.fn(),
  navigate: vi.fn(),
  dispatch: (value: unknown) => value,
}));
vi.mock("notistack", () => ({ closeSnackbar: mocks.close, enqueueSnackbar: vi.fn() }));
vi.mock("../../../hooks/useNavigation", () => ({ defaultTrashPath: "cloudreve://trash" }));
vi.mock("../../../redux/hooks", () => ({
  useAppDispatch: () => mocks.dispatch,
  useAppSelector: (read: (state: unknown) => unknown) => read({ fileManager: [{ sessionRevision: mocks.revision }] }),
}));
vi.mock("../../../redux/thunks/dialog", () => ({ showAggregatedErrorDialog: mocks.details }));
vi.mock("../../../redux/thunks/filemanager", () => ({ navigateToPath: mocks.navigate }));
vi.mock("../../../redux/thunks/recovery", () => ({ restoreBatch: mocks.restore }));
vi.mock("../../../session", () => ({ default: { currentLoginOrNull: () => ({ user: { id: mocks.account } }) } }));

const first = { id: "A", path: "cloudreve://trash/first" };
const second = { id: "B", path: "cloudreve://trash/second" };
const batch = { session: 0, accountId: "alice", entries: [first, second] };
const i18n = createInstance();
let root: Root;
let host: HTMLDivElement;
const mount = () =>
  act(async () =>
    root.render(
      <I18nextProvider i18n={i18n}>
        <RecoveryNotice id="one" initial={{ kind: "undo", batch }} />
      </I18nextProvider>,
    ),
  );
const find = (text: string) => [...host.querySelectorAll("button")].find((item) => item.textContent === text);
const click = (text: string) => act(async () => find(text)!.click());
const advance = (ms: number) =>
  act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });

beforeEach(async () => {
  vi.useFakeTimers();
  vi.clearAllMocks();
  mocks.account = "alice";
  mocks.revision = 0;
  if (!i18n.isInitialized)
    await i18n.init({ lng: "zh", defaultNS: "application", resources: { zh: { application, common } } });
  host = document.createElement("div");
  const wrapper = document.createElement("div");
  wrapper.className = "notistack-CollapseWrapper";
  host.append(wrapper);
  document.body.appendChild(host);
  root = createRoot(wrapper);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.useRealTimers();
});

describe("undo notice", () => {
  it("stays hidden behind nested dialogs and restores the pending receipt when the picker is cancelled", async () => {
    let cancel!: (result: RecoveryResult) => void;
    mocks.restore
      .mockResolvedValueOnce({ kind: "remaining", batch, restored: 0 })
      .mockReturnValueOnce(new Promise((resolve) => (cancel = resolve)))
      .mockResolvedValueOnce({ kind: "done", batch: { ...batch, entries: [] }, restored: 2 });
    await mount();
    await click("撤销");
    await click("恢复到");
    const first = document.createElement("div");
    const second = document.createElement("div");
    first.className = second.className = "MuiDialog-root";
    await act(async () => document.body.append(first, second));
    expect(host.style.display).toBe("none");
    await act(async () => {
      cancel({ kind: "cancelled" });
      first.remove();
    });
    expect(host.style.display).toBe("none");
    await act(async () => second.remove());
    expect(host.style.display).toBe("");
    expect(document.activeElement).toBe(find("恢复到"));
    await click("恢复到");
    expect(mocks.restore).toHaveBeenLastCalledWith(batch, true);
    expect(host.textContent).toContain("已还原 2 项");
  });

  it("pauses undo expiry for the entire time a picker or editor dialog is visible", async () => {
    const dialog = document.createElement("div");
    dialog.className = "MuiDialog-root";
    document.body.append(dialog);
    await mount();
    await advance(20000);
    expect(host.style.display).toBe("none");
    expect(mocks.close).not.toHaveBeenCalled();
    await act(async () => dialog.remove());
    await advance(15000);
    expect(mocks.close).toHaveBeenCalledWith("one");
  });

  it("blocks double activation and offers recovery only for unacknowledged items", async () => {
    let finish!: (value: RecoveryResult) => void;
    mocks.restore
      .mockReturnValueOnce(new Promise((resolve) => (finish = resolve)))
      .mockResolvedValueOnce({ kind: "done", batch: { ...batch, entries: [] }, restored: 1 });
    await mount();
    expect(host.textContent).toContain("已将 2 项移至回收站");
    expect(host.textContent).not.toContain("cloudreve://");
    await act(async () => {
      find("撤销")!.click();
      find("撤销")!.click();
    });
    expect(mocks.restore).toHaveBeenCalledExactlyOnceWith(batch, false);
    expect(find("撤销")?.disabled).toBe(true);
    await advance(16000);
    expect(mocks.close).not.toHaveBeenCalled();
    const pending = { ...batch, entries: [second] };
    const details = {
      code: 40081,
      msg: "partial",
      data: { restored: [first.path] },
      aggregated_error: { [second.path]: { code: 409, msg: "exists", data: null } },
    };
    await act(async () => finish({ kind: "remaining", batch: pending, restored: 1, details }));
    expect(find("撤销")).toBeUndefined();
    expect(host.textContent).toContain("已还原 1 项，仍有 1 项待处理");
    expect(find("还原")).toBeTruthy();
    await click(common.errorDetails);
    expect(mocks.details).toHaveBeenCalledExactlyOnceWith(details);
    await click("恢复到");
    expect(mocks.restore).toHaveBeenLastCalledWith(pending, true);
    expect(find("恢复到")).toBeUndefined();
    expect(host.textContent).toContain("已还原 1 项");
  });

  it("allows inspection without retrying unconfirmed results", async () => {
    mocks.restore.mockResolvedValueOnce({ kind: "unknown", batch: { ...batch, entries: [] }, restored: 0 });
    await mount();
    await click("撤销");
    expect(find("还原")).toBeUndefined();
    expect(find("恢复到")).toBeUndefined();
    await click("查看回收站");
    expect(mocks.navigate).toHaveBeenCalledExactlyOnceWith(0, "cloudreve://trash");
    expect(mocks.close).toHaveBeenCalledExactlyOnceWith("one");
  });

  it("pauses the timeout for keyboard focus and forgets the receipt when the login changes", async () => {
    await mount();
    await act(async () => find("撤销")!.focus());
    await advance(16000);
    expect(mocks.close).not.toHaveBeenCalled();
    mocks.account = "bob";
    mocks.revision++;
    await mount();
    expect(host.textContent).toBe("");
    expect(mocks.close).toHaveBeenCalledWith("one");
    expect(mocks.restore).not.toHaveBeenCalled();
  });

  it("expires an unattended undo prompt without storing it", async () => {
    await mount();
    await advance(15000);
    expect(mocks.close).toHaveBeenCalledExactlyOnceWith("one");
    expect(mocks.restore).not.toHaveBeenCalled();
  });
});
