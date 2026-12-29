import { configureStore } from "@reduxjs/toolkit";
import { createElement } from "react";
import { createRoot } from "react-dom/client";
import { act } from "react-dom/test-utils";
import { Provider, useSelector } from "react-redux";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { FileResponse, FileType, ListResponse, NavigatorCapability, ViewerType } from "../../api/explorer.ts";
import { AppError } from "../../api/request.ts";
import { useFileEvents } from "../../hooks/useFileEvents.ts";
import Boolset from "../../util/boolset";
import fileManager, { clearSessionCache, setPrimaryVersion, setSelected, setContextMenu } from "../fileManagerSlice.ts";
import globalState, { closeVersionControlDialog, setCodeViewer, setSidebar } from "../globalStateSlice.ts";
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
import { refreshLiveList, handleFileChanges } from "./liveFiles.ts";
import { checkViewer } from "./liveViewer.ts";
import { openViewer, openViewers } from "./viewer.ts";

const mocks = vi.hoisted(() => ({
  list: vi.fn(),
  info: vi.fn(),
  capacity: vi.fn(),
  resolve: vi.fn(),
  update: vi.fn(),
  open: vi.fn(),
  sidebar: vi.fn(),
  notify: vi.fn(),
  ticket: vi.fn(),
  session: vi.fn(),
  listeners: new Set<() => void>(),
  accountId: "alice",
}));
vi.mock("../../api/api.ts", () => ({
  getFileList: mocks.list,
  getFileInfo: mocks.info,
  getUserCapacity: mocks.capacity,
}));
vi.mock("../../api/request.ts", () => ({
  AppError: class extends Error {},
  ApiPrefix: "/api/v4",
  defaultOpts: {},
  send: () => async () => ({ user: { id: "alice" } }),
}));
vi.mock("../../api/fileEvents.ts", () => ({ getFileEventTicket: mocks.ticket }));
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
    currentLoginOrNull: () => mocks.session() ?? { user: { id: mocks.accountId } },
    subscribe: (listener: () => void) => {
      mocks.listeners.add(listener);
      return () => mocks.listeners.delete(listener);
    },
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
vi.mock("../siteConfigSlice.ts", () => ({ Viewers: {}, ViewersByID: {}, ConfigLoadState: { Loaded: 2 } }));
vi.mock("./dialog.ts", () => ({}));
vi.mock("./file.ts", () => ({ openFile: mocks.open, openSidebar: mocks.sidebar }));
vi.mock("./share.ts", () => ({ refreshShareInfo: () => ({ type: "test/refreshShare" }) }));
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

describe("live file list", () => {
  const sync = (index = 0) => refreshLiveList(index, new AbortController().signal);

  it("warns once per remote version without replacing an editor's original file", async () => {
    const { dispatch, getState } = setup();
    const original = { ...file, primary_entity: "first" };
    dispatch(setCodeViewer({ open: true, file: original }));
    const check = () => dispatch(checkViewer([{ kind: "files" }]));
    mocks.info.mockReturnValueOnce(async () => original);
    await check();
    expect(mocks.notify).not.toHaveBeenCalled();
    mocks.info.mockReturnValue(async () => ({ ...original, primary_entity: "second" }));
    await check();
    await check();
    expect(mocks.notify).toHaveBeenCalledOnce();
    expect(getState().globalState.codeViewer?.file).toEqual(original);
  });

  it("wires a signed-in tab to Redux, updates the rendered list, and disconnects on account switch", async () => {
    const login = { user: { id: "alice" } };
    mocks.session.mockReturnValue(login);
    mocks.ticket.mockReturnValue(async () => "nonce");
    mocks.capacity.mockReturnValue(async () => ({ used: 0 }));
    const config = { basic: { loaded: 1, config: { file_event_ws: true, user: login.user } } };
    const store = configureStore({
      reducer: {
        fileManager,
        globalState,
        siteConfig: (state: typeof config = config, action) =>
          action.type === "site/loaded" ? { basic: { ...state.basic, loaded: 2 } } : state,
      },
    });
    const dispatch = store.dispatch as unknown as AppDispatch;
    await dispatch(setTargetPath(0, folder.path));
    await dispatch(navigateReconcile(0));
    const close = vi.fn();
    let socket!: WebSocket;
    vi.stubGlobal(
      "WebSocket",
      class {
        close = close;
        constructor() {
          socket = this as unknown as WebSocket;
        }
      },
    );
    const host = document.createElement("div");
    const root = createRoot(host);
    function List() {
      useFileEvents();
      const current = useSelector((s: ReturnType<typeof store.getState>) => s.fileManager[0].list);
      return createElement("span", null, current?.files.map((item) => item.name).join());
    }
    const frame = async (data: unknown) =>
      act(async () => {
        socket.onmessage?.(new MessageEvent("message", { data: JSON.stringify(data) }));
      });
    try {
      await act(async () => root.render(createElement(Provider, { store, children: createElement(List) })));
      expect(mocks.ticket).not.toHaveBeenCalled(); // A cached site config is insufficient.
      await act(async () => {
        store.dispatch({ type: "site/loaded" });
      });
      expect(mocks.ticket).toHaveBeenCalledExactlyOnceWith("alice", expect.any(AbortSignal));
      await frame({ type: "ready" });
      expect(host.textContent).toBe("report.md");
      mocks.list.mockReturnValueOnce(async () => ({ ...listing, files: [{ ...file, name: "remote.md" }] }));
      await frame({ type: "changed", changes: [{ kind: "files" }] });
      expect(host.textContent).toBe("remote.md");
      await act(async () => {
        mocks.session.mockReturnValue({ user: { id: "bob" } });
        mocks.listeners.forEach((listener) => listener());
      });
      expect(close).toHaveBeenCalledOnce();
      mocks.list.mockClear();
      await frame({ type: "changed", changes: [{ kind: "files" }] });
      expect(mocks.list).not.toHaveBeenCalled();
      expect(mocks.ticket).toHaveBeenCalledOnce();
    } finally {
      await act(async () => root.unmount());
      vi.unstubAllGlobals();
    }
    expect(mocks.listeners.size).toBe(0);
  });

  it("keeps the selection by ID, closes a stale menu and never replays workspace actions", async () => {
    const { dispatch, load, getState } = setup();
    await load();
    dispatch(setSelected({ index: 0, value: [file] }));
    dispatch(
      setContextMenu({
        index: 0,
        value: {
          targets: { [file.path]: file },
          open: true,
          pos: { x: 1, y: 2 },
          type: "file",
          fmIndex: 0,
        },
      }),
    );
    const renamed = { ...file, path: folder.path + "/new.md", name: "new.md" };
    const replacement = { ...file, id: "replacement" };
    mocks.list.mockReturnValueOnce(() => Promise.resolve({ ...listing, files: [renamed, replacement] }));
    const refresh = dispatch(sync());
    expect(getState().fileManager[0].loading).toBe(false);
    await refresh;
    const fm = getState().fileManager[0];
    expect(fm.selected).toEqual({ [renamed.path]: renamed });
    expect(fm.contextMenuOpen).toBe(false);
    expect(mocks.open).not.toHaveBeenCalled();
    expect(mocks.update).not.toHaveBeenCalled();
  });

  it("replays the loaded cursor range from fresh page boundaries, preserving a manual continuation", async () => {
    const { dispatch, load, getState } = setup();
    const page = (files: FileResponse[], next: string) => () =>
      Promise.resolve({
        ...listing,
        files,
        pagination: { ...listing.pagination, next_token: next },
      });
    mocks.list.mockReturnValueOnce(page([file], "old")).mockReturnValueOnce(page([{ ...file, id: "2" }], "old-2"));
    await load();
    await dispatch(navigateReconcile(0, { next_page: true }));
    mocks.list.mockReturnValueOnce(page([file], "fresh")).mockReturnValueOnce(page([], "continue"));
    await dispatch(sync());
    const fm = getState().fileManager[0];
    expect(fm.list?.files).toEqual([file]);
    expect(fm.pagePrompt).toBe("more");
    expect(fm.list?.pagination.next_token).toBe("continue");
    expect(mocks.list.mock.calls.map(([r]) => r.next_page_token)).toEqual([undefined, "old", undefined, "fresh"]);
  });

  it("discards slow responses on account change and keeps an independent folder picker", async () => {
    const { dispatch, load, getState } = setup();
    await load();
    await load(1);
    let resolve!: (value: ListResponse) => void;
    mocks.list.mockReturnValueOnce(() => new Promise((done) => (resolve = done)));
    const main = dispatch(sync());
    mocks.list.mockReturnValueOnce(() => Promise.resolve({ ...listing, files: [] }));
    await dispatch(sync(1));
    expect(getState().fileManager[1].list?.files).toEqual([]);
    dispatch(clearSessionCache({ index: 0, value: undefined }));
    resolve({ ...listing, files: [] });
    await main;
    expect(getState().fileManager[0].list?.files).toEqual([file]);
  });

  it("follows a moved folder by ID even if the old path has a replacement", async () => {
    const { dispatch, load } = setup();
    await load(1);
    const replacement = { ...folder, id: "decoy" };
    mocks.list.mockReturnValueOnce(() => Promise.resolve({ ...listing, parent: replacement }));
    mocks.resolve.mockReturnValueOnce(() => Promise.resolve({ ...folder, path: "cloudreve://alice@my/New" }));
    await dispatch(sync(1));
    expect(mocks.resolve.mock.calls[0][0]).toBe(folder.id);
    expect(await dispatch((_dispatch, getState) => getState().fileManager[1].path)).toBe("cloudreve://my/New");
  });

  it.each(["my", "secret@share"])("finds a surviving ancestor of a removed subtree in %s", async (host) => {
    const { dispatch, getState } = setup();
    const path = `cloudreve://${host}/keep`;
    await dispatch(setTargetPath(1, path + "/gone/child"));
    await dispatch(navigateReconcile(1));
    const failure = () =>
      Promise.reject(Object.assign(new AppError({ code: 404, msg: "gone", data: undefined }), { code: 404 }));
    mocks.resolve.mockReturnValueOnce(failure);
    mocks.list.mockReturnValueOnce(failure).mockReturnValueOnce(failure);
    await dispatch(sync(1));
    expect(getState().fileManager[1].path).toBe(path);
    expect(mocks.resolve).toHaveBeenCalledTimes(host === "my" ? 1 : 0);
    expect(mocks.list.mock.calls.slice(-2).map(([req]) => req.uri)).toEqual([path + "/gone", path]);
    expect(mocks.update).not.toHaveBeenCalled();
  });

  it("does not lose a change that arrives during a foreground request and a duplicate paging click", async () => {
    const { dispatch, load, getState } = setup();
    let resolve!: (value: ListResponse) => void;
    mocks.list.mockReturnValueOnce(() => new Promise((done) => (resolve = done)));
    const first = load();
    await Promise.resolve();
    await dispatch(navigateReconcile(0, { next_page: true }));
    mocks.list.mockReturnValueOnce(() => Promise.resolve({ ...listing, files: [] }));
    const refresh = dispatch(sync());
    resolve(listing);
    await Promise.all([first, refresh]);
    expect(getState().fileManager[0].list?.files).toEqual([]);
    expect(mocks.list).toHaveBeenCalledTimes(2);
  });

  it("prevents a pending read from restoring a revoked share", async () => {
    const { dispatch, getState } = setup();
    const root = "cloudreve://restricted@share";
    await dispatch(setTargetPath(0, root));
    await dispatch(navigateReconcile(0));
    let resolve!: (value: ListResponse) => void;
    mocks.list.mockReturnValueOnce(() => new Promise((done) => (resolve = done)));
    const read = dispatch(sync());
    dispatch(handleFileChanges([{ kind: "revoked", root }]));
    resolve(listing);
    await read;
    expect(getState().fileManager[0].list).toBeUndefined();
    expect(getState().fileManager[0].selected).toEqual({});
    expect(getState().fileManager[0].showError).toBe(true);
  });
});
