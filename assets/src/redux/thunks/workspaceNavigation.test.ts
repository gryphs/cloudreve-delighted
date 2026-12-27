import { configureStore } from "@reduxjs/toolkit";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { FileResponse, FileType, ListResponse, NavigatorCapability, ViewerType } from "../../api/explorer.ts";
import Boolset from "../../util/boolset";
import fileManager, { clearSessionCache, setPrimaryVersion } from "../fileManagerSlice.ts";
import globalState, { closeVersionControlDialog, setSidebar } from "../globalStateSlice.ts";
import type { AppDispatch } from "../store.ts";
import {
  loadChild,
  navigateFromWorkspace,
  navigateReconcile,
  navigateToPath,
  resetFm,
  setTargetPath,
  updateUserCapacity,
} from "./filemanager.ts";
import { openViewer, openViewers } from "./viewer.ts";

const mocks = vi.hoisted(() => ({
  list: vi.fn(),
  capacity: vi.fn(),
  resolve: vi.fn(),
  update: vi.fn(),
  open: vi.fn(),
  sidebar: vi.fn(),
  notify: vi.fn(),
  accountId: "alice",
}));
vi.mock("../../api/api.ts", () => ({ getFileList: mocks.list, getUserCapacity: mocks.capacity }));
vi.mock("../../api/request.ts", () => ({ AppError: class extends Error {} }));
vi.mock("../../api/workspace.ts", () => ({ getWorkspaceItem: mocks.resolve, updateWorkspace: mocks.update }));
vi.mock("../../component/Common/Snackbar/snackbar.tsx", () => ({}));
vi.mock("../../component/FileManager/ContextMenu/useActionDisplayOpt.ts", () => ({}));
vi.mock("../../component/FileManager/FileManager.tsx", () => ({ FileManagerIndex: { main: 0, selector: 1 } }));
vi.mock("../../component/FileManager/Pagination/PaginationFooter.tsx", () => ({}));
vi.mock("../../component/FileManager/TopBar/ViewOptionPopover.tsx", () => ({ MinPageSize: 50 }));
vi.mock("../../component/Uploader/core", () => ({}));
vi.mock("../../component/Uploader/core/uploader/base.ts", () => ({}));
vi.mock("../../hooks/useNavigation.tsx", () => ({}));
vi.mock("../../router", () => ({ router: { navigate: vi.fn() } }));
vi.mock("../../session", () => ({
  default: {
    currentLoginOrNull: () => ({ user: { id: mocks.accountId } }),
    getWithFallback: () => undefined,
    get: () => undefined,
  },
  UserSettings: {},
}));
vi.mock("../../util", () => ({
  fileExtension: (name: string) => name.split(".").pop(),
  getFileLinkedUri: (file: FileResponse) => file.path,
  sleep: () => Promise.resolve(),
}));
vi.mock("../siteConfigSlice.ts", () => ({ Viewers: {}, ViewersByID: {} }));
vi.mock("./dialog.ts", () => ({}));
vi.mock("./file.ts", () => ({ openFile: mocks.open, openSidebar: mocks.sidebar }));
vi.mock("./share.ts", () => ({}));
vi.mock("notistack", () => ({ enqueueSnackbar: mocks.notify }));

const folder: FileResponse = {
  id: "folder",
  name: "Archive",
  path: "cloudreve://my/Archive",
  type: FileType.folder,
  owned: true,
  created_at: "",
  updated_at: "",
  size: 0,
};
const file = { ...folder, id: "current", path: folder.path + "/report.md", name: "report.md", type: FileType.file };
const capability = new Boolset()
  .set(NavigatorCapability.comment, true)
  .set(NavigatorCapability.info, true)
  .set(NavigatorCapability.version_control, true)
  .toString();
const listing: ListResponse = {
  files: [file],
  parent: folder,
  props: { max_page_size: 100, order_by_options: [], order_direction_options: [] },
  pagination: { page_size: 30, page: 0, is_cursor: true },
};

function setup() {
  const store = configureStore({ reducer: { fileManager, globalState, siteConfig: () => ({ explorer: {} }) } });
  const dispatch = store.dispatch as unknown as AppDispatch;
  const load = async (index = 0) => {
    await dispatch(setTargetPath(index, folder.path));
    await dispatch(navigateReconcile(index));
  };
  return { dispatch, load, getState: store.getState };
}

beforeEach(() => {
  vi.resetAllMocks();
  mocks.accountId = "alice";
  mocks.list.mockReturnValue(() => Promise.resolve(listing));
  mocks.resolve.mockReturnValue(() => Promise.resolve(file));
  mocks.update.mockReturnValue(() => Promise.resolve());
  mocks.open.mockReturnValue({ type: "test/open" });
  mocks.sidebar.mockReturnValue({ type: "test/sidebar" });
});

describe("file manager search", () => {
  const search = "cloudreve://trash/?name=budget";
  const empty = (token?: string) => ({
    ...listing,
    files: [],
    pagination: { ...listing.pagination, next_token: token },
  });
  const more = { next_page: true, manual: true };

  it("waits for a click after each empty cursor page and retries the same token after a network failure", async () => {
    const { dispatch, getState } = setup();
    mocks.list
      .mockReturnValueOnce(() => Promise.resolve(empty("one")))
      .mockReturnValueOnce(() => Promise.resolve(empty("two")))
      .mockReturnValueOnce(() => Promise.reject(new Error("network")));
    await dispatch(setTargetPath(0, search));
    await dispatch(navigateReconcile(0));
    expect(getState().fileManager[0].pagePrompt).toBe("more");
    await dispatch(navigateReconcile(0, { next_page: true }));
    expect(mocks.list).toHaveBeenCalledOnce();
    const pending = dispatch(navigateReconcile(0, more));
    expect(getState().fileManager[0].pagePrompt).toBe("loading");
    await dispatch(navigateReconcile(0, more));
    await pending;
    expect(getState().fileManager[0].pagePrompt).toBe("more");
    await dispatch(navigateReconcile(0, more));
    expect(getState().fileManager[0].pagePrompt).toBe("retry");
    expect(getState().fileManager[0].showError).toBe(false);
    await dispatch(navigateReconcile(0, more));
    expect(getState().fileManager[0].pagePrompt).toBeUndefined();
    expect(getState().fileManager[0].list?.files).toEqual([file]);
    expect(mocks.list.mock.calls.map(([request]) => request.next_page_token)).toEqual([undefined, "one", "two", "two"]);
    expect(mocks.list.mock.calls.every(([request]) => request.uri === search)).toBe(true);
  });

  it("keeps earlier files on an empty continuation, but routes lost access to the normal error screen", async () => {
    const { dispatch, getState } = setup();
    mocks.list
      .mockReturnValueOnce(() => Promise.resolve({ ...empty("one"), files: [file] }))
      .mockReturnValueOnce(() => Promise.resolve(empty("two")))
      .mockReturnValueOnce(() => Promise.reject({ response: { status: 403 } }));
    await dispatch(setTargetPath(0, search));
    await dispatch(navigateReconcile(0));
    await dispatch(navigateReconcile(0, { next_page: true }));
    expect(getState().fileManager[0].pagePrompt).toBe("more");
    expect(getState().fileManager[0].list?.files).toEqual([file]);
    await dispatch(navigateReconcile(0, { next_page: true }));
    expect(mocks.list).toHaveBeenCalledTimes(2);
    await dispatch(navigateReconcile(0, more));
    expect(getState().fileManager[0].pagePrompt).toBeUndefined();
    expect(getState().fileManager[0].showError).toBe(true);
  });

  it("allows the folder picker to load while a main search is still pending", async () => {
    const { dispatch, load, getState } = setup();
    let finish!: (value: ListResponse) => void;
    mocks.list.mockReturnValueOnce(() => new Promise((resolve) => (finish = resolve)));
    await dispatch(setTargetPath(0, search));
    const pending = dispatch(navigateReconcile(0));
    await load(1);
    finish(empty("later"));
    await pending;
    expect(getState().fileManager[0].list?.pagination.next_token).toBe("later");
    expect(getState().fileManager[0].loading).toBe(false);
    expect(getState().fileManager[1].list?.files).toEqual([file]);
  });

  it("discards stale rows before they can populate recent suggestions", async () => {
    const { dispatch, getState } = setup();
    let finish!: (value: ListResponse) => void;
    let child!: (value: ListResponse) => void;
    mocks.list
      .mockReturnValueOnce(() => new Promise((resolve) => (finish = resolve)))
      .mockReturnValueOnce(() => new Promise((resolve) => (child = resolve)));
    await dispatch(setTargetPath(0, search));
    const pending = dispatch(navigateReconcile(0));
    const tree = dispatch(loadChild(0, folder.path));
    mocks.accountId = "bob";
    finish(listing);
    child(listing);
    await Promise.all([pending, tree]);
    expect(getState().fileManager[0].tree).toEqual({});
    expect(getState().fileManager[0].list).toBeUndefined();
  });

  it("drops the old page, cursor and files when the query changes", async () => {
    const { dispatch, getState } = setup();
    const first = folder.path + "?name=old";
    const next = folder.path + "?name=new&category=document";
    mocks.list.mockReturnValueOnce(() =>
      Promise.resolve({ ...listing, pagination: { ...listing.pagination, page: 4, next_token: "older" } }),
    );
    await dispatch(setTargetPath(0, first));
    await dispatch(navigateReconcile(0));
    expect(getState().fileManager[0].list?.pagination.page).toBe(4);
    await dispatch(setTargetPath(0, next));
    expect(getState().fileManager[0].list).toBeUndefined();
    await dispatch(navigateReconcile(0));
    expect(mocks.list).toHaveBeenLastCalledWith({ uri: next, page: undefined, next_page_token: undefined });
  });
});

describe("storage quota", () => {
  const capacity = { used: 0, total: 0 };

  it("coalesces reads and never lets them overwrite a later refresh after a write", async () => {
    const { dispatch, getState } = setup();
    let finish!: (value: typeof capacity) => void;
    mocks.capacity
      .mockReturnValueOnce(() => new Promise((resolve) => (finish = resolve)))
      .mockReturnValueOnce(() => Promise.resolve(capacity));
    const first = dispatch(updateUserCapacity(0, true));
    await dispatch(updateUserCapacity(0, true));
    expect(mocks.capacity).toHaveBeenCalledOnce();
    await dispatch(updateUserCapacity(0));
    finish({ used: 8, total: 10 });
    await first;
    expect(getState().fileManager[0].capacity).toEqual({ accountId: "alice", status: "ready", data: capacity });
  });

  it("hides the old quota on an account change and invalidates reads on sign out", async () => {
    const { dispatch, getState } = setup();
    let finish!: (value: typeof capacity) => void;
    mocks.capacity
      .mockReturnValueOnce(() => Promise.resolve(capacity))
      .mockReturnValueOnce(() => Promise.reject(new Error("network")))
      .mockReturnValueOnce(() => new Promise((resolve) => (finish = resolve)));
    await dispatch(updateUserCapacity(0));
    mocks.accountId = "bob";
    await dispatch(updateUserCapacity(0));
    expect(getState().fileManager[0].capacity).toEqual({ accountId: "bob", status: "failed" });
    const pending = dispatch(updateUserCapacity(0));
    dispatch(clearSessionCache({ index: 0, value: undefined }));
    finish({ used: 2, total: 1 });
    await pending;
    expect(getState().fileManager[0].capacity).toBeUndefined();
  });
});

describe("workspace navigation", () => {
  it("only records the explicit folder selection, after matching the loaded parent", async () => {
    const { dispatch, load } = setup();
    await dispatch(navigateToPath(0, folder.path, folder));
    expect(mocks.update).not.toHaveBeenCalled();
    await load();
    expect(mocks.update).toHaveBeenCalledExactlyOnceWith([folder.id], { opened: true });
    await load();
    await dispatch(navigateToPath(1, folder.path, folder));
    await load(1);
    expect(mocks.update).toHaveBeenCalledTimes(1);
  });

  it("does not record a failed or replaced directory, even on a later refresh", async () => {
    const { dispatch, load } = setup();
    mocks.list.mockReturnValueOnce(() => Promise.reject({ message: "network" }));
    await dispatch(navigateToPath(0, folder.path, folder));
    await load();
    await load();
    expect(mocks.update).not.toHaveBeenCalled();
    const other = setup();
    await other.dispatch(navigateToPath(0, folder.path, { ...folder, id: "previous" }));
    await other.load();
    expect(mocks.update).not.toHaveBeenCalled();
  });

  it("locates without opening, and only launches the viewer for the intended ID", async () => {
    const { dispatch, load, getState } = setup();
    dispatch(navigateFromWorkspace(file, "locate"));
    await load();
    expect(getState().fileManager[0].selected[file.path]?.id).toBe(file.id);
    expect(mocks.open).not.toHaveBeenCalled();
    dispatch(navigateFromWorkspace(file, "open"));
    await load();
    expect(mocks.open).toHaveBeenCalledExactlyOnceWith(0, file);
    expect(mocks.update).not.toHaveBeenCalled();
    expect(getState().fileManager[0].workspaceTarget).toBeUndefined();
  });

  it("does not open a same-name replacement or act for a different account", async () => {
    const { dispatch, load } = setup();
    dispatch(navigateFromWorkspace({ ...file, id: "removed" }, "open"));
    await load();
    expect(mocks.notify).toHaveBeenCalledOnce();
    dispatch(navigateFromWorkspace(file, "open"));
    mocks.accountId = "bob";
    await load();
    expect(mocks.open).not.toHaveBeenCalled();
  });

  it("locates an off-page item through a single ID lookup instead of enumerating its directory", async () => {
    const { dispatch, load } = setup();
    mocks.list.mockReturnValueOnce(() =>
      Promise.resolve({ ...listing, files: [], pagination: { ...listing.pagination, next_token: "more" } }),
    );
    dispatch(navigateFromWorkspace(file, "locate"));
    await load();
    expect(mocks.resolve).toHaveBeenCalledExactlyOnceWith(file.id);
    expect(mocks.sidebar).toHaveBeenCalledExactlyOnceWith(0, file);
    expect(mocks.list).toHaveBeenCalledOnce();
    expect(mocks.update).not.toHaveBeenCalled();
  });

  it("opens a folder's discussion at its parent, even after a rename, without entering it", async () => {
    const { dispatch, load, getState } = setup();
    const directory = { ...folder, id: "subfolder", path: "cloudreve://alice@my/Archive/Draft" };
    const renamed = { ...directory, name: "Budget", path: folder.path + "/Budget", capability };
    mocks.list.mockReturnValueOnce(() => Promise.resolve({ ...listing, files: [renamed] }));
    dispatch(navigateFromWorkspace(directory, "discussion"));
    await load();
    expect(getState().fileManager[0].selected[renamed.path]).toEqual(renamed);
    expect(mocks.sidebar).toHaveBeenCalledExactlyOnceWith(0, renamed, "discussion");
    expect(mocks.open).not.toHaveBeenCalled();
    expect(mocks.update).not.toHaveBeenCalled();
    expect(mocks.resolve).not.toHaveBeenCalled();
  });

  it.each(["discussion", "details"] as const)(
    "opens %s by ID beyond page one without changing history",
    async (tab) => {
      const { dispatch, load } = setup();
      const current = { ...file, capability };
      mocks.list.mockReturnValueOnce(() =>
        Promise.resolve({ ...listing, files: [], pagination: { ...listing.pagination, total_items: 102 } }),
      );
      mocks.resolve.mockReturnValueOnce(() => Promise.resolve(current));
      dispatch(navigateFromWorkspace(file, tab));
      await load();
      expect(mocks.resolve).toHaveBeenCalledExactlyOnceWith(file.id);
      expect(mocks.sidebar).toHaveBeenCalledExactlyOnceWith(0, current, tab);
      expect(mocks.open).not.toHaveBeenCalled();
      expect(mocks.update).not.toHaveBeenCalled();
    },
  );

  it("manages versions only for a revalidated accessible file, including off-page items", async () => {
    const { dispatch, load, getState } = setup();
    dispatch(navigateFromWorkspace(file, "versions"));
    await load();
    expect(mocks.notify).toHaveBeenCalledOnce();
    expect(getState().globalState.versionControlDialogOpen).toBeFalsy();
    mocks.list.mockReturnValueOnce(() =>
      Promise.resolve({ ...listing, files: [], pagination: { ...listing.pagination, next_token: "more" } }),
    );
    const renamed = { ...file, capability, name: "Latest", path: folder.path + "/Latest" };
    mocks.resolve.mockReturnValueOnce(() => Promise.resolve(renamed));
    dispatch(navigateFromWorkspace(file, "versions"));
    await load();
    expect(getState().globalState.versionControlDialogOpen).toBe(true);
    expect(getState().globalState.versionControlDialogFile).toEqual(renamed);
    dispatch(closeVersionControlDialog());
    expect(getState().globalState.versionControlDialogFile).toBeUndefined();
    expect(mocks.sidebar).not.toHaveBeenCalled();
    expect(mocks.open).not.toHaveBeenCalled();
    expect(mocks.update).not.toHaveBeenCalled();
  });

  it("updates the selected version size without changing a same-path replacement in another list", async () => {
    const { dispatch, load, getState } = setup();
    dispatch(navigateFromWorkspace(file, "locate"));
    await load();
    const replacement = { ...file, id: "replacement" };
    mocks.list.mockReturnValueOnce(() => Promise.resolve({ ...listing, files: [replacement] }));
    await load(1);
    dispatch(setPrimaryVersion({ file, version: "older", size: 37 }));
    expect(getState().fileManager[0].selected[file.path]).toMatchObject({ primary_entity: "older", size: 37 });
    expect(getState().fileManager[0].list?.files[0]).toMatchObject({ primary_entity: "older", size: 37 });
    expect(getState().fileManager[1].list?.files[0]).toEqual(replacement);
  });

  it("does not display a discussion after a lookup failure, loss of permission or an account change", async () => {
    const { dispatch, load } = setup();
    dispatch(navigateFromWorkspace(file, "discussion"));
    await load();
    expect(mocks.notify).toHaveBeenCalledOnce();
    mocks.list.mockReturnValue(() =>
      Promise.resolve({ ...listing, files: [], pagination: { ...listing.pagination, next_token: "more" } }),
    );
    mocks.resolve.mockReturnValueOnce(() => Promise.reject(new Error("network")));
    dispatch(navigateFromWorkspace(file, "discussion"));
    await load();
    expect(mocks.notify).toHaveBeenCalledTimes(2);
    let finish!: (file: FileResponse) => void;
    mocks.resolve.mockReturnValueOnce(() => new Promise((resolve) => (finish = resolve)));
    dispatch(navigateFromWorkspace(file, "discussion"));
    await load();
    mocks.accountId = "bob";
    finish({ ...file, capability });
    await Promise.resolve();
    expect(mocks.notify).toHaveBeenCalledTimes(2);
    expect(mocks.sidebar).not.toHaveBeenCalled();
  });

  it("resets the sidebar tab on an ordinary selection and forgets the target on exit", () => {
    const { dispatch, getState } = setup();
    dispatch(setSidebar({ open: true, target: file, tab: "discussion" }));
    expect(getState().globalState.sidebarTab).toBe("discussion");
    dispatch(setSidebar({ open: true, target: folder }));
    expect(getState().globalState.sidebarTab).toBeUndefined();
    dispatch(resetFm(0));
    expect(getState().globalState.sidebarOpen).toBe(false);
    expect(getState().globalState.sidebarTarget).toBeUndefined();
  });

  it("records a viewer launch, never merely opening the app chooser", async () => {
    const { dispatch, getState } = setup();
    await dispatch(openViewers(0, file));
    expect(getState().globalState.viewerSelector?.open).toBe(true);
    expect(mocks.update).not.toHaveBeenCalled();
    const viewer = { type: ViewerType.builtin, id: "markdown", icon: "", display_name: "Markdown", exts: ["md"] };
    await dispatch(openViewer(file, viewer, file.size));
    expect(getState().globalState.markdownViewer?.open).toBe(true);
    expect(mocks.update).toHaveBeenCalledExactlyOnceWith([file.id], { opened: true });
  });
});
