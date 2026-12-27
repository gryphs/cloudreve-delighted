import { configureStore } from "@reduxjs/toolkit";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { FileResponse, FileType, ListResponse, ViewerType } from "../../api/explorer.ts";
import fileManager from "../fileManagerSlice.ts";
import globalState from "../globalStateSlice.ts";
import type { AppDispatch } from "../store.ts";
import { navigateFromWorkspace, navigateReconcile, navigateToPath, setTargetPath } from "./filemanager.ts";
import { openViewer, openViewers } from "./viewer.ts";

const mocks = vi.hoisted(() => ({
  list: vi.fn(),
  resolve: vi.fn(),
  update: vi.fn(),
  open: vi.fn(),
  sidebar: vi.fn(),
  notify: vi.fn(),
  accountId: "alice",
}));
vi.mock("../../api/api.ts", () => ({ getFileList: mocks.list }));
vi.mock("../../api/request.ts", () => ({ AppError: class extends Error {} }));
vi.mock("../../api/workspace.ts", () => ({ getWorkspaceItem: mocks.resolve, updateWorkspace: mocks.update }));
vi.mock("../../component/Common/Snackbar/snackbar.tsx", () => ({}));
vi.mock("../../component/FileManager/ContextMenu/useActionDisplayOpt.ts", () => ({}));
vi.mock("../../component/FileManager/FileManager.tsx", () => ({ FileManagerIndex: { main: 0, selector: 1 } }));
vi.mock("../../component/FileManager/Pagination/PaginationFooter.tsx", () => ({}));
vi.mock("../../component/FileManager/Search/AdvanceSearch/ConditionBox.tsx", () => ({}));
vi.mock("../../component/FileManager/TopBar/ViewOptionPopover.tsx", () => ({}));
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
    dispatch(navigateFromWorkspace(file, true));
    await load();
    expect(getState().fileManager[0].selected[file.path]?.id).toBe(file.id);
    expect(mocks.open).not.toHaveBeenCalled();
    dispatch(navigateFromWorkspace(file, false));
    await load();
    expect(mocks.open).toHaveBeenCalledExactlyOnceWith(0, file);
    expect(mocks.update).not.toHaveBeenCalled();
    expect(getState().fileManager[0].workspaceTarget).toBeUndefined();
  });

  it("does not open a same-name replacement or act for a different account", async () => {
    const { dispatch, load } = setup();
    dispatch(navigateFromWorkspace({ ...file, id: "removed" }, false));
    await load();
    expect(mocks.notify).toHaveBeenCalledOnce();
    dispatch(navigateFromWorkspace(file, false));
    mocks.accountId = "bob";
    await load();
    expect(mocks.open).not.toHaveBeenCalled();
  });

  it("locates an off-page item through a single ID lookup instead of enumerating its directory", async () => {
    const { dispatch, load } = setup();
    mocks.list.mockReturnValueOnce(() =>
      Promise.resolve({ ...listing, files: [], pagination: { ...listing.pagination, next_token: "more" } }),
    );
    dispatch(navigateFromWorkspace(file, true));
    await load();
    expect(mocks.resolve).toHaveBeenCalledExactlyOnceWith(file.id);
    expect(mocks.sidebar).toHaveBeenCalledExactlyOnceWith(0, file);
    expect(mocks.list).toHaveBeenCalledOnce();
    expect(mocks.update).not.toHaveBeenCalled();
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
