import { createInstance } from "i18next";
import { createRoot, Root } from "react-dom/client";
import { act } from "react-dom/test-utils";
import { I18nextProvider } from "react-i18next";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import application from "../../../../public/locales/en-US/application.json";
import common from "../../../../public/locales/en-US/common.json";
import zhApplication from "../../../../public/locales/zh-CN/application.json";
import zhCommon from "../../../../public/locales/zh-CN/common.json";
import { FileType } from "../../../api/explorer";
import { modifiedPeriod, readSearch } from "../../../util/search";
import { SearchIndicator } from "./SearchIndicator";
import SearchPopup from "./SearchPopup";

const mocks = vi.hoisted(() => ({
  account: "alice",
  navigate: vi.fn(),
  clear: vi.fn(),
  popup: vi.fn(),
  dispatch: (value: unknown) => value,
}));
const directory = "cloudreve://my/Project";
function stateFor(path: string, open = true, single = false) {
  const { base, params } = readSearch(path);
  return {
    globalState: { searchPopupOpen: open },
    fileManager: [{ path, pure_path: base, search_params: params, tree: {}, list: { single_file_view: single } }],
    siteConfig: { explorer: { config: {} } },
  };
}
let state = stateFor(directory);
vi.mock("../../../redux/hooks", () => ({
  useAppDispatch: () => mocks.dispatch,
  useAppSelector: (select: (value: typeof state) => unknown) => select(state),
}));
vi.mock("../../../redux/thunks/filemanager", () => ({ navigateToPath: mocks.navigate, clearSearch: mocks.clear }));
vi.mock("../../../redux/globalStateSlice", () => ({ setSearchPopup: mocks.popup }));
vi.mock("../../../hooks/useNavigation", () => ({ defaultPath: "cloudreve://my" }));
vi.mock("../../../session", () => ({
  default: { currentLoginOrNull: () => (mocks.account ? { user: { id: mocks.account } } : null) },
}));
vi.mock("../../../util", () => ({ sizeToString: (n: number) => n + " B" }));
vi.mock("../FileManager", () => ({ FileManagerIndex: { main: 0 } }));
vi.mock("./SearchSuggestions", () => ({ default: () => null }));
vi.mock("../ContextMenu/ContextMenu.tsx", async () => {
  const { Divider, MenuItem } = await import("@mui/material");
  return { DenseDivider: Divider, SquareMenuItem: MenuItem };
});
vi.mock("../Sidebar/CustomProps/CustomProps.tsx", () => ({ customPropsMetadataPrefix: "props:" }));
vi.mock("./AdvanceSearch/CustomPropsConditon.tsx", () => ({ CustomPropsConditon: () => null }));
vi.mock("../../Common/Form/PathSelectorForm.tsx", () => ({ PathSelectorForm: () => <div>Folder picker</div> }));
vi.mock("notistack", () => ({ useSnackbar: () => ({ enqueueSnackbar: vi.fn() }) }));

let host: HTMLDivElement;
let root: Root;
const i18n = createInstance();
const render = (path = directory, open = true, lng = "en", single = false) =>
  act(async () => {
    state = stateFor(path, open, single);
    await i18n.changeLanguage(lng);
    root.render(<I18nextProvider i18n={i18n}>{open ? <SearchPopup /> : <SearchIndicator />}</I18nextProvider>);
  });
const dialog = () => document.querySelector<HTMLElement>('[role="dialog"]')!;
const input = () => dialog().querySelector<HTMLInputElement>("input[type=text]")!;
const button = (label: string, scope: ParentNode = dialog()) => {
  const result = [...scope.querySelectorAll("button")].find(
    (item) => (item.getAttribute("aria-label") ?? item.textContent) === label,
  );
  if (!result) throw new Error("Missing button " + label + " in " + scope.textContent);
  return result;
};
const click = (element: HTMLElement) => act(async () => element.click());
const combo = (name: string) => {
  const result = [...dialog().querySelectorAll<HTMLElement>('[role="combobox"]')].find((item) => {
    const id = item.getAttribute("aria-labelledby")?.split(" ")[0];
    return !!id && document.getElementById(id)?.textContent === name;
  });
  if (!result) throw new Error("Missing combobox " + name);
  return result;
};
const pick = async (label: string, value: string) => {
  await act(async () => {
    combo(label).dispatchEvent(new MouseEvent("mousedown", { button: 0, bubbles: true }));
  });
  const result = [...document.querySelectorAll<HTMLElement>('[role="option"]')].find(
    (item) => item.textContent === value,
  );
  if (!result) throw new Error("Missing option " + value);
  await click(result);
};
const type = (value: string) =>
  act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input(), value);
    input().dispatchEvent(new Event("input", { bubbles: true }));
  });
const pressEnter = (isComposing = false) =>
  act(async () => {
    input().dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, isComposing }));
  });
const lastSearch = () => readSearch(mocks.navigate.mock.calls[mocks.navigate.mock.calls.length - 1][1]);

beforeEach(async () => {
  mocks.account = "alice";
  vi.clearAllMocks();
  if (!i18n.isInitialized) {
    await i18n.init({
      lng: "en",
      defaultNS: "application",
      resources: { en: { application, common }, zh: { application: zhApplication, common: zhCommon } },
    });
  }
  await import("./AdvanceSearch/AdvanceSearch");
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(new DOMRect(10, 10, 180, 40));
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.mocked(HTMLElement.prototype.getBoundingClientRect).mockRestore();
});

describe("file search dialog", () => {
  it("can search a category alone or combine location, type, local dates and grouped keywords", async () => {
    await render(directory, true, "zh");
    expect(combo("搜索位置").textContent).toBe("当前文件夹 · Project");
    expect(button("搜索").disabled).toBe(true);
    await pick("类别", "文档");
    await click(button("搜索"));
    expect(lastSearch()).toEqual({ base: directory, params: { category: "document" } });
    await pick("搜索位置", "我的文件");
    await pick("文件类型", "文件");
    await pick("修改时间", "最近 7 天");
    await type('预算 "第三 季度"');
    await pressEnter();
    expect(lastSearch()).toEqual({
      base: "cloudreve://my",
      params: {
        category: "document",
        type: FileType.file,
        ...modifiedPeriod(7),
        name: ["预算", '"第三 季度"'],
        case_folding: true,
      },
    });
    await click(button("重置"));
    expect(button("搜索").disabled).toBe(true);
    expect(combo("类别").textContent).toBe("不限");
    expect(combo("搜索位置").textContent).toBe("当前文件夹 · Project");
    expect(input().value).toBe("");
  });

  it("clears only the keywords and restores focus without dismissing the dialog", async () => {
    await render(directory + "?name=old&category=document");
    await click(button("Clear keywords"));
    expect(input().value).toBe("");
    expect(document.activeElement).toBe(input());
    expect(combo("Category").textContent).toBe("Documents");
    expect(mocks.popup).not.toHaveBeenCalled();
    await click(button(common.close));
    expect(mocks.popup).toHaveBeenCalledWith(false);
  });

  it("never commits an IME candidate or a search for the previous account", async () => {
    await render();
    await type("预算");
    await pressEnter(true);
    await act(async () => {
      input().dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
    });
    await pressEnter();
    expect(button("Search").disabled).toBe(true);
    await act(async () => {
      input().dispatchEvent(new CompositionEvent("compositionend", { bubbles: true }));
    });
    expect(mocks.navigate).not.toHaveBeenCalled();
    await pressEnter();
    expect(lastSearch().params.name).toEqual(["预算"]);
    mocks.account = "bob";
    await pressEnter();
    expect(mocks.navigate).toHaveBeenCalledOnce();
  });

  it("restores current filters from an old link, keeps both advanced and quick changes on return", async () => {
    await render(
      directory + "?name=old&name=word&use_or&type=folder&category=document&size_lte=4096&exact_meta_owner=Bob",
    );
    expect(input().value).toBe("old word");
    expect(combo("Category").textContent).toBe("Documents");
    expect(combo("File type").textContent).toBe("Folder");
    expect(dialog().textContent).toContain("Match any keyword");
    expect(dialog().textContent).toContain("Case sensitive");
    await pick("Category", "Videos");
    await click(button("Advanced search"));
    expect(dialog().textContent).toContain("Folder picker");
    expect(combo("Category").textContent).toBe("Videos");
    await click(button("Remove filter · File type"));
    await click(button("Back"));
    expect(combo("File type").textContent).toBe("Any");
    await click(button("Search"));
    expect(lastSearch()).toEqual({
      base: directory,
      params: {
        name: ["old", "word"],
        name_op_or: true,
        category: "video",
        size_lte: 4096,
        metadata_strong_match: { owner: "Bob" },
      },
    });
  });

  it("allows filter-only searches and clearing filters on a guest single-file share without exposing the password", async () => {
    mocks.account = "";
    const path = "cloudreve://abc:secret@share";
    await render(path, true, "en", true);
    expect(combo("Search in").textContent).toBe("This share");
    expect(dialog().innerHTML).not.toContain("secret");
    await pick("Modified", "Today");
    await click(button("Search"));
    expect(lastSearch()).toEqual({ base: path, params: modifiedPeriod(1) });
    await render(mocks.navigate.mock.calls[0][1], false, "en", true);
    await click(button("Remove filter · Today", host));
    expect(mocks.navigate).toHaveBeenLastCalledWith(0, path);
    await click(button("Clear filter", host));
    expect(mocks.clear).toHaveBeenCalledExactlyOnceWith(0);
  });

  it("removes one keyword or category independently and keeps the remaining conditions", async () => {
    const path = directory + "?name=one&name=two&case_folding&category=image&type=file&size_gte=50&updated_lte=60";
    await render(path, false);
    await click(button("Remove filter · one", host));
    expect(lastSearch().params).toEqual({ ...readSearch(path).params, name: ["two"] });
    await click(button("Remove filter · Photos", host));
    expect(lastSearch().params).toEqual({ ...readSearch(path).params, category: undefined });
    await click(button("Edit filters", host));
    expect(mocks.popup).toHaveBeenCalledWith(true);
  });

  it("drops the draft on path changes and restores the current URI on reopen", async () => {
    await render();
    await type("unsaved");
    await render("cloudreve://trash");
    expect(dialog()).toBeNull();
    expect(mocks.popup).toHaveBeenCalledWith(false);
    await render("cloudreve://trash", false);
    await render("cloudreve://trash?meta_sys%3Arestore_uri=Budget%2520draft");
    expect(input().value).toBe("Budget draft");
    await pressEnter();
    expect(lastSearch().params.name).toEqual(["Budget draft"]);
  });
});
