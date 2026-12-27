import { createInstance } from "i18next";
import { createRoot, Root } from "react-dom/client";
import { act } from "react-dom/test-utils";
import { I18nextProvider } from "react-i18next";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import application from "../../../../public/locales/zh-CN/application.json";
import common from "../../../../public/locales/zh-CN/common.json";
import SaveAs from "./SaveAs";
import StaleVersionConfirm from "./StaleVersionConfirm";

const mocks = vi.hoisted(() => ({
  resolve: vi.fn(),
  reject: vi.fn(),
  ask: vi.fn(),
  dispatch: (value: unknown) => value,
  path: "cloudreve://my",
  globals: {} as Record<string, unknown>,
}));
vi.mock("../../../redux/hooks", () => ({
  useAppDispatch: () => mocks.dispatch,
  useAppSelector: (read: (state: unknown) => unknown) =>
    read({
      globalState: mocks.globals,
      fileManager: [{ pure_path: "cloudreve://my", current_fs: "my" }, { list: { files: [] } }],
    }),
}));
vi.mock("../../../redux/globalStateSlice", () => ({ closeStaleVersionDialog: vi.fn(), closeSaveAsDialog: vi.fn() }));
vi.mock("../../../redux/thunks/dialog", () => ({
  staleVersionDialogPromisePool: { prompt: { resolve: mocks.resolve, reject: mocks.reject } },
  saveAsDialogPromisePool: { prompt: { resolve: mocks.resolve, reject: mocks.reject } },
  askSaveAs: mocks.ask,
}));
vi.mock("../../../redux/thunks/file", () => ({
  validateFileNamePure: (name: string, used: string[]) =>
    used.includes(name) ? "同名对象已存在" : !name || name.includes("/") ? "名称无效" : undefined,
}));
vi.mock("../FileManager", () => ({ FileManagerIndex: { main: 0, selector: 1 } }));
vi.mock("../FolderPicker", () => ({ default: () => null, useFolderSelector: () => [undefined, mocks.path] }));
vi.mock("../../../session", () => ({ default: {} }));

const i18n = createInstance();
let root: Root;
let host: HTMLDivElement;
const mount = (saveAs = false) =>
  act(async () => {
    root.render(<I18nextProvider i18n={i18n}>{saveAs ? <SaveAs /> : <StaleVersionConfirm />}</I18nextProvider>);
  });
const button = (text: string) => [...document.querySelectorAll("button")].find((item) => item.textContent === text);
beforeEach(async () => {
  vi.clearAllMocks();
  mocks.path = "cloudreve://my";
  mocks.globals = {
    staleVersionDialogOpen: true,
    staleVersionUri: "cloudreve://my/a.txt",
    staleVersionPromiseId: "prompt",
    staleFileIdentity: true,
  };
  if (!i18n.isInitialized)
    await i18n.init({ lng: "zh", defaultNS: "application", resources: { zh: { application, common } } });
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

describe("editor conflict choices", () => {
  it("explains a replacement without exposing an overwrite action or the source URI", async () => {
    mocks.ask.mockResolvedValueOnce({ uri: "cloudreve://my", name: "新的 #.txt" });
    await mount();
    expect(document.body.textContent).toContain("文件已移动或被替换");
    expect(document.body.textContent).toContain("保留在编辑器中");
    expect(document.body.textContent).not.toContain("cloudreve://");
    expect(button(application.modals.overwrite)).toBeUndefined();
    await act(async () => button(application.modals.saveAs)!.click());
    expect(mocks.ask).toHaveBeenCalledWith("a.txt");
    expect(mocks.resolve).toHaveBeenCalledExactlyOnceWith({
      overwrite: false,
      saveAs: "cloudreve://my/%E6%96%B0%E7%9A%84%20%23.txt",
    });
  });

  it("keeps explicit overwrite available for changes to the same file", async () => {
    mocks.globals.staleFileIdentity = false;
    await mount();
    expect(document.body.textContent).toContain("版本冲突");
    await act(async () => button(application.modals.overwrite)!.click());
    expect(mocks.resolve).toHaveBeenCalledExactlyOnceWith({ overwrite: true });
  });

  it("cancels a conflict without accepting it", async () => {
    await mount();
    await act(async () => button(common.cancel)!.click());
    expect(mocks.reject).toHaveBeenCalledExactlyOnceWith("cancel");
    expect(mocks.resolve).not.toHaveBeenCalled();
  });

  it("prevents a duplicate retry, ignores IME Enter and allows a different destination", async () => {
    mocks.globals = {
      saveAsDialogOpen: true,
      saveAsInitialName: "draft.txt",
      saveAsConflictPath: "cloudreve://my/draft.txt",
      saveAsPromiseId: "prompt",
    };
    await mount(true);
    expect(document.body.textContent).toContain("同名对象已存在");
    expect(button(application.modals.saveAs)!.disabled).toBe(true);
    mocks.path = "cloudreve://my/other";
    await mount(true);
    expect(button(application.modals.saveAs)!.disabled).toBe(false);
    const input = document.querySelector("input")!;
    const press = (isComposing: boolean) =>
      act(async () => {
        input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, isComposing }));
      });
    await press(true);
    expect(mocks.resolve).not.toHaveBeenCalled();
    await press(false);
    expect(mocks.resolve).toHaveBeenCalledExactlyOnceWith({ uri: mocks.path, name: "draft.txt" });
  });
});
