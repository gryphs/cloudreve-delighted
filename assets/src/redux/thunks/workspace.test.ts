import { configureStore } from "@reduxjs/toolkit";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { FileResponse, FileType, Metadata } from "../../api/explorer.ts";
import { getReceivedShares } from "../../api/workspace.ts";
import { canStarSelection, isWorkspaceFile, toggleStarValue } from "../../util/workspace.ts";
import fileManager, { addSelected, appendTreeCache, applyListResponse, setContextMenu } from "../fileManagerSlice.ts";
import { recordWorkspaceOpen, setStarred } from "./workspace.ts";

const mocks = vi.hoisted(() => ({ send: vi.fn(), user: "alice" as string | undefined }));
vi.mock("../../api/request.ts", () => ({ send: mocks.send, defaultOpts: {} }));
vi.mock("../../session", () => ({
  default: {
    currentLoginOrNull: () => (mocks.user ? { user: { id: mocks.user } } : null),
    getWithFallback: () => undefined,
  },
  UserSettings: {},
}));

const file = (attrs: Partial<FileResponse> = {}): FileResponse => ({
  id: "A",
  path: "cloudreve://my/资料/report.txt",
  type: FileType.file,
  name: "report.txt",
  size: 12,
  created_at: "2025-01-01",
  updated_at: "2025-02-01",
  owned: true,
  ...attrs,
});

function setup() {
  const store = configureStore({ reducer: { fileManager } });
  const value = {
    files: [file(), file({ id: "B", path: "cloudreve://my/b" })],
    pagination: { page: 0, page_size: 30, is_cursor: true },
    props: { max_page_size: 100, order_by_options: [], order_direction_options: [] },
  };
  store.dispatch(applyListResponse({ index: 0, value }));
  store.dispatch(addSelected({ index: 0, value: value.files }));
  const shared = file({ path: "cloudreve://share/report.txt" });
  store.dispatch(appendTreeCache({ index: 0, value: [[file(), shared], undefined] }));
  store.dispatch(appendTreeCache({ index: 1, value: [[file({ id: "replacement" })], undefined] }));
  store.dispatch(
    setContextMenu({
      index: 0,
      value: { open: true, type: "file", fmIndex: 0, targets: { [file().path]: file() }, pos: { x: 0, y: 0 } },
    }),
  );
  // Only the file manager slice participates in these thunks.
  return { ...store, dispatch: store.dispatch as unknown as import("../store.ts").AppDispatch };
}

beforeEach(() => {
  mocks.user = "alice";
  mocks.send.mockReset().mockReturnValue(() => Promise.resolve());
});

describe("personal workspace", () => {
  it("requests only the received page without visiting individual links", () => {
    const { signal } = new AbortController();
    getReceivedShares("50%_report", "more", signal);
    expect(mocks.send).toHaveBeenCalledExactlyOnceWith(
      "/share/received",
      { method: "GET", signal, params: { page_size: 30, q: "50%_report", next_page_token: "more" } },
      expect.objectContaining({ bypassSnackbar: expect.any(Function) }),
    );
  });

  it("only accepts personal files and folders, with or without the explicit account", () => {
    expect(isWorkspaceFile(file(), "alice")).toBe(true);
    expect(isWorkspaceFile(file({ path: "cloudreve://alice@my/projects", type: FileType.folder }), "alice")).toBe(true);
    expect(isWorkspaceFile(file(), undefined)).toBe(false);
    expect(canStarSelection([], "alice")).toBe(false);
  });

  it.each([
    { path: "cloudreve://my" },
    { path: "cloudreve://bob@my/same-name" },
    { path: "cloudreve://secret@share/home" },
    { path: "cloudreve://trash/deleted" },
    { path: "cloudreve://shared_with_me/saved" },
    { path: "invalid" },
    { metadata: { [Metadata.upload_session_id]: "" } },
    { metadata: { [Metadata.share_redirect]: "cloudreve://secret@share/" } },
    { metadata: { [Metadata.restore_uri]: "cloudreve://my/deleted" } },
    { owned: false },
  ])("excludes %o from personal marks and mixed actions", async (attrs) => {
    const { dispatch } = setup();
    dispatch(recordWorkspaceOpen(file(attrs)));
    expect(await dispatch(setStarred([file(), file(attrs)], true))).toBe(false);
    expect(mocks.send).not.toHaveBeenCalled();
  });

  it("only updates matching personal IDs and paths after a successful batch", async () => {
    const { dispatch, getState } = setup();
    const targets = [file(), file({ id: "B", path: "cloudreve://my/b", starred: true })];
    expect(toggleStarValue(targets)).toBe(true);
    expect(toggleStarValue([targets[1]])).toBe(false);
    await dispatch(setStarred(targets, true));
    expect(mocks.send).toHaveBeenCalledExactlyOnceWith(
      "/file/workspace",
      { method: "PATCH", data: { ids: ["A"], starred: true } },
      {},
    );
    const [main, picker] = getState().fileManager;
    expect(main.list?.files[0]).toEqual(file({ starred: true }));
    expect(main.selected[file().path].starred).toBe(true);
    expect(main.tree[file().path].file?.starred).toBe(true);
    expect(main.contextMenuTargets?.[file().path].starred).toBe(true);
    expect(main.tree["cloudreve://share/report.txt"].file?.starred).toBeUndefined();
    expect(picker.tree[file().path].file?.starred).toBeUndefined();
  });

  it("leaves cached items unchanged after failed writes or a session switch", async () => {
    const { dispatch, getState } = setup();
    mocks.send.mockReturnValueOnce(() => Promise.reject(new Error("network")));
    await expect(dispatch(setStarred([file()], true))).rejects.toThrow("network");
    const pending = dispatch(setStarred([file()], true));
    mocks.user = "bob";
    expect(await pending).toBe(false);
    expect(getState().fileManager[0].list?.files[0].starred).toBeUndefined();
  });

  it("sends an ID-only history write independently from stars and skips oversized batches", async () => {
    const { dispatch } = setup();
    dispatch(recordWorkspaceOpen(file({ starred: true })));
    expect(
      await dispatch(
        setStarred(
          Array.from({ length: 101 }, () => file()),
          true,
        ),
      ),
    ).toBe(false);
    expect(mocks.send).toHaveBeenCalledExactlyOnceWith(
      "/file/workspace",
      { method: "PATCH", data: { ids: ["A"], opened: true } },
      expect.objectContaining({ bypassSnackbar: expect.any(Function) }),
    );
  });
});
