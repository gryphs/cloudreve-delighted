import { configureStore } from "@reduxjs/toolkit";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { FileResponse, FileType, Metadata, RestoreReport } from "../../api/explorer";
import { AppError } from "../../api/request";
import fileManager, {
  appendTreeCache,
  applyListResponse,
  clearSessionCache,
  invalidateLiveTree,
  setPathProps,
  setSelected,
} from "../fileManagerSlice";
import globalState from "../globalStateSlice";
import type { AppDispatch } from "../store";
import { deleteDialogPromisePool, pathSelectionDialogPromisePool } from "./dialog";
import { deleteFile, loadFileThumb, refreshSingleFileSymbolicLinks, restoreFile, setFileVersion } from "./file";
import { restoreBatch } from "./recovery";

const mocks = vi.hoisted(() => ({
  account: "alice",
  restore: vi.fn(),
  remove: vi.fn(),
  display: vi.fn(),
  version: vi.fn(),
  thumb: vi.fn(),
  list: vi.fn(),
  metadata: vi.fn(),
  refresh: vi.fn(),
  capacity: vi.fn(),
  tree: vi.fn(),
}));
vi.mock("../../api/api", () => ({
  sendRestoreFile: mocks.restore,
  sendDeleteFiles: mocks.remove,
  setCurrentVersion: mocks.version,
  getFileList: mocks.list,
  getFileThumb: mocks.thumb,
  sendMetadataPatch: mocks.metadata,
}));
vi.mock("../../api/request", () => ({
  Code: { BatchOperationNotFullyCompleted: 40081 },
  AppError: class extends Error {
    constructor(public response: { data: unknown; code: number; aggregated_error?: unknown }) {
      super("partial");
    }
    get code() {
      return this.response.code;
    }
    get aggregatedError() {
      return this.response.aggregated_error;
    }
  },
}));
vi.mock("../../component/Common/Snackbar/RecoveryNotice", () => ({ showRecovery: mocks.display }));
vi.mock("../../component/Uploader/core", () => ({}));
vi.mock("../../constants", () => ({ loadingDebounceMs: 1000 }));
vi.mock("../../component/Common/Snackbar/snackbar", () => ({}));
vi.mock("../../component/FileManager/ContextMenu/useActionDisplayOpt", () => ({}));
vi.mock("../../component/FileManager/Dialogs/PathSelection", () => ({}));
vi.mock("../../component/FileManager/Dnd/DndWrappedFile", () => ({}));
vi.mock("../../component/FileManager/FileManager", () => ({ FileManagerIndex: { main: 0, selector: 1 } }));
vi.mock("../../component/FileManager/TopBar/ViewOptionPopover", () => ({ MinPageSize: 50 }));
vi.mock("../../hooks/useNavigation", () => ({ defaultPath: "cloudreve://my" }));
vi.mock("../../session", () => ({
  default: {
    currentLoginOrNull: () => (mocks.account ? { user: { id: mocks.account } } : null),
    get: () => undefined,
    getWithFallback: () => undefined,
  },
  UserSettings: {},
}));
vi.mock("../../session/utils", () => ({}));
vi.mock("../../util", () => ({
  getFileLinkedUri: (file: FileResponse) => file.metadata?.[Metadata.share_redirect] ?? file.path,
}));
vi.mock("../../util/permission", () => ({}));
vi.mock("../siteConfigSlice", () => ({}));
vi.mock("./download", () => ({}));
vi.mock("./filemanager", () => ({
  updateUserCapacity: mocks.capacity,
  navigateReconcile: mocks.refresh,
  loadChild: mocks.tree,
}));
vi.mock("./share", () => ({}));
vi.mock("./site", () => ({}));
vi.mock("./viewer", () => ({}));
vi.mock("notistack", () => ({ enqueueSnackbar: vi.fn(), closeSnackbar: vi.fn() }));

const file: FileResponse = {
  id: "A",
  type: FileType.file,
  path: "cloudreve://my/budget",
  name: "budget",
  created_at: "",
  updated_at: "",
  size: 2,
  owned: true,
};
const other = { ...file, id: "B", path: "cloudreve://my/budget-old", name: "budget-old" };
const first = { id: "A", path: "cloudreve://trash/first" };
const second = { id: "B", path: "cloudreve://trash/second" };
const batch = { accountId: "alice", session: 0, entries: [first, second] };
const soft = { skip_soft_delete: false, unlink: false };

function setup() {
  const store = configureStore({ reducer: { fileManager, globalState } });
  const dispatch = store.dispatch as unknown as AppDispatch;
  const path = "cloudreve://my";
  dispatch(
    setPathProps({
      index: 0,
      value: {
        path,
        path_elements: [],
        path_root: path,
        pure_path: path,
        path_root_with_category: path,
        pure_path_with_category: path,
        current_fs: "my",
      },
    }),
  );
  const rows = (files: FileResponse[]) => {
    dispatch(
      applyListResponse({
        index: 0,
        value: {
          files,
          props: { max_page_size: 100, order_by_options: [], order_direction_options: [] },
          pagination: { page: 0, page_size: 30, is_cursor: true },
        },
      }),
    );
    dispatch(setSelected({ index: 0, value: files }));
    dispatch(appendTreeCache({ index: 0, value: [files, path] }));
  };
  rows([file, other]);
  const prompt = () => deleteDialogPromisePool[store.getState().fileManager[0].deleteFileModalPromiseId!];
  const picker = () => pathSelectionDialogPromisePool[store.getState().globalState.pathSelectPromiseId!];
  return { dispatch, getState: store.getState, prompt, picker, rows };
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.account = "alice";
  mocks.restore.mockReturnValue(() => Promise.resolve({ restored: [first.path, second.path] }));
  mocks.remove.mockReturnValue(() => Promise.resolve({ trashed: [first, second] }));
  mocks.capacity.mockReturnValue({ type: "test/capacity" });
  mocks.refresh.mockReturnValue({ type: "test/list" });
  mocks.tree.mockReturnValue({ type: "test/tree" });
  mocks.version.mockReturnValue(() => Promise.resolve());
});

describe("live thumbnails", () => {
  it("can process the next invalidation after a failed thumbnail in only one manager", async () => {
    const { dispatch, getState } = setup();
    mocks.thumb.mockReturnValueOnce(() => Promise.reject(new Error("unsupported")));
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      await expect(dispatch(loadFileThumb(0, file))).resolves.toBeNull();
    } finally {
      warn.mockRestore();
    }
    expect(Object.keys(getState().fileManager[1].tree)).not.toContain(file.path);
    dispatch(invalidateLiveTree({ revoked: false }));
    expect(getState().fileManager[0].tree[file.path]).toBeUndefined();
  });

  it("keeps a pending preview for the same file while the tree is being refreshed", async () => {
    const { dispatch, getState } = setup();
    mocks.thumb.mockReturnValueOnce(() => Promise.resolve({ url: "current" }));
    const result = dispatch(loadFileThumb(0, file));
    dispatch(invalidateLiveTree({ revoked: false }));
    await expect(result).resolves.toBe("current");
    expect(getState().fileManager[0].tree[file.path].thumb?.src).toBe("current");
  });

  it.each([true, false])("ignores a late response for an old version (success = %s)", async (success) => {
    const { dispatch, getState, rows } = setup();
    mocks.thumb.mockReturnValueOnce(() =>
      success ? Promise.resolve({ url: "old" }) : Promise.reject(new Error("gone")),
    );
    const old = dispatch(loadFileThumb(0, file));
    const next = { ...file, primary_entity: "v2" };
    rows([next]);
    mocks.thumb.mockReturnValueOnce(() => Promise.resolve({ url: "new" }));
    await expect(dispatch(loadFileThumb(0, next))).resolves.toBe("new");
    await expect(old).resolves.toBeNull();
    expect(getState().fileManager[0].tree[file.path].thumb?.src).toBe("new");
    expect(getState().fileManager[0].list?.files[0].metadata?.[Metadata.thumbDisabled]).toBeUndefined();
  });
});

describe("delete and restore integration", () => {
  it("does not retarget a shortcut after a session change while resolving a shared file", async () => {
    const { dispatch } = setup();
    const shortcut = { ...file, metadata: { [Metadata.share_redirect]: "cloudreve://link@share/old" } };
    mocks.list.mockReturnValueOnce(() =>
      Promise.resolve({ files: [{ ...other, path: "cloudreve://link@share/new" }] }),
    );
    const result = dispatch(refreshSingleFileSymbolicLinks(shortcut));
    dispatch(clearSessionCache({ index: 0, value: undefined }));
    expect(await result).toEqual(shortcut);
    expect(mocks.metadata).not.toHaveBeenCalled();
  });

  it("uses only the receipt of the committed part of a deletion", async () => {
    const { dispatch, getState, prompt } = setup();
    mocks.remove.mockReturnValueOnce(() =>
      Promise.reject(
        new AppError({
          code: 40081,
          msg: "partial",
          data: { trashed: [first] },
          aggregated_error: { [other.path]: { code: 409, msg: "moved", data: null } },
        }),
      ),
    );
    const task = dispatch(deleteFile(0, [file, other]));
    prompt().resolve(soft);
    await task;
    expect(mocks.remove).toHaveBeenCalledExactlyOnceWith(
      { ...soft, uris: [file.path, other.path], file_ids: ["A", "B"], report: true },
      "alice",
    );
    expect(mocks.display).toHaveBeenCalledExactlyOnceWith({
      kind: "undo",
      name: "budget",
      batch: { ...batch, entries: [first] },
    });
    expect(getState().fileManager[0].list?.files).toEqual([other]);
    expect(Object.keys(getState().fileManager[0].selected)).toEqual([other.path]);
    expect(Object.keys(deleteDialogPromisePool)).toHaveLength(0);
  });

  it("does not dismiss a new selection at the same path or display undo for a server without receipts", async () => {
    const { dispatch, getState, prompt, rows } = setup();
    mocks.remove.mockReturnValueOnce(() => Promise.resolve());
    const task = dispatch(deleteFile(0, [file]));
    prompt().resolve(soft);
    const replacement = { ...file, id: "new" };
    rows([replacement]);
    await task;
    expect(getState().fileManager[0].list?.files).toEqual([replacement]);
    expect(getState().fileManager[0].tree[file.path].file).toEqual(replacement);
    expect(mocks.display).not.toHaveBeenCalled();
  });

  it("keeps an anonymous share deletion unreported and never offers undo for permanent deletion", async () => {
    const { dispatch, prompt } = setup();
    const hard = dispatch(deleteFile(0, [file]));
    prompt().resolve({ ...soft, skip_soft_delete: true });
    await hard;
    expect(mocks.remove).toHaveBeenLastCalledWith(
      { ...soft, skip_soft_delete: true, uris: [file.path], file_ids: ["A"] },
      "alice",
    );
    mocks.account = "";
    const shared = { ...file, path: "cloudreve://link@share/budget", owned: false };
    const task = dispatch(deleteFile(0, [shared]));
    prompt().resolve(soft);
    await task;
    expect(mocks.remove).toHaveBeenLastCalledWith({ ...soft, uris: [shared.path], file_ids: ["A"] }, null);
    mocks.account = "alice";
    const signedIn = dispatch(deleteFile(0, [shared]));
    prompt().resolve(soft);
    await signedIn;
    expect(mocks.remove).toHaveBeenLastCalledWith({ ...soft, uris: [shared.path], file_ids: ["A"] }, "alice");
    expect(mocks.display).not.toHaveBeenCalled();
  });

  it("does not fall back to unguarded deletion for a mixed batch containing a virtual item", async () => {
    const { dispatch, prompt } = setup();
    await dispatch(deleteFile(0, [file, { ...other, id: "" }]));
    expect(prompt()).toBeUndefined();
    expect(mocks.remove).not.toHaveBeenCalled();
  });

  it("separates same-tick prompts, cancels the superseded one and rejects account changes", async () => {
    const { dispatch, prompt } = setup();
    const previous = dispatch(deleteFile(0, [file]));
    const next = dispatch(deleteFile(0, [other]));
    prompt().reject("cancel");
    await Promise.all([previous, next]);
    expect(mocks.remove).not.toHaveBeenCalled();
    const task = dispatch(deleteFile(0, [other]));
    mocks.account = "bob";
    prompt().resolve(soft);
    await task;
    expect(mocks.remove).not.toHaveBeenCalled();
  });

  it("keeps only the unsuccessful URIs and retries them in another folder", async () => {
    const { dispatch, getState, picker, rows } = setup();
    rows([
      { ...file, ...first },
      { ...other, ...second },
    ]);
    mocks.restore.mockReturnValueOnce(() =>
      Promise.reject(
        new AppError({
          code: 40081,
          msg: "partial",
          data: { restored: [first.path] },
          aggregated_error: { [second.path]: { code: 409, msg: "exists", data: null } },
        }),
      ),
    );
    const result = await dispatch(restoreBatch(batch));
    expect(mocks.restore).toHaveBeenCalledExactlyOnceWith({ uris: [first.path, second.path], report: true }, "alice");
    expect(result).toMatchObject({
      kind: "remaining",
      restored: 1,
      batch: { ...batch, entries: [second] },
      details: { code: 40081, aggregated_error: { [second.path]: { code: 409 } } },
    });
    expect(getState().fileManager[0].tree).toEqual({});
    expect(Object.keys(getState().fileManager[0].selected)).toEqual([second.path]);
    expect(mocks.refresh).toHaveBeenCalledOnce();
    if (result.kind !== "remaining") throw new Error("Missing remaining batch");
    const retry = dispatch(restoreBatch(result.batch, true));
    expect(getState().globalState.pathSelectDialogVariant).toBe("restore");
    picker().resolve("cloudreve://my/other");
    expect((await retry).kind).toBe("done");
    expect(mocks.restore).toHaveBeenLastCalledWith(
      { uris: [second.path], report: true, dst: "cloudreve://my/other" },
      "alice",
    );
  });

  it("supports manual restoration to the root and handles an unreported success conservatively", async () => {
    const { dispatch, picker } = setup();
    mocks.restore.mockReturnValueOnce(() => Promise.resolve());
    const task = dispatch(restoreFile(0, [{ ...file, ...first }], true));
    picker().resolve("cloudreve://my");
    await task;
    expect(mocks.restore).toHaveBeenCalledExactlyOnceWith(
      { uris: [first.path], report: true, dst: "cloudreve://my" },
      "alice",
    );
    expect(mocks.display).toHaveBeenCalledWith({ kind: "unknown", restored: 0, batch: { ...batch, entries: [] } });
    expect(mocks.refresh).toHaveBeenCalledOnce();
  });

  it("rejects foreign destinations and session switches before or after a request", async () => {
    const { dispatch, picker } = setup();
    const task = dispatch(restoreBatch(batch, true));
    picker().resolve("cloudreve://bob@my/other");
    expect((await task).kind).toBe("cancelled");
    expect(mocks.restore).not.toHaveBeenCalled();
    const request = dispatch(restoreBatch(batch));
    dispatch(clearSessionCache({ index: 0, value: undefined }));
    expect((await request).kind).toBe("expired");
    expect((await dispatch(restoreBatch(batch))).kind).toBe("expired");
    expect(mocks.refresh).not.toHaveBeenCalled();
  });

  it("blocks repeated submissions of one receipt while allowing an independent deletion of the same file", async () => {
    const { dispatch } = setup();
    let finish!: (value: RestoreReport) => void;
    mocks.restore.mockReturnValueOnce(() => new Promise((resolve) => (finish = resolve)));
    const pending = dispatch(restoreBatch(batch));
    expect((await dispatch(restoreBatch(batch))).kind).toBe("cancelled");
    const later = { ...first, path: "cloudreve://trash/later" };
    mocks.restore.mockReturnValueOnce(() => Promise.resolve({ restored: [later.path] }));
    expect((await dispatch(restoreBatch({ ...batch, entries: [later] }))).kind).toBe("done");
    finish({ restored: [first.path, second.path] });
    expect((await pending).kind).toBe("done");
    expect(mocks.restore).toHaveBeenCalledTimes(2);
  });

  it("binds a primary version change to the selected file ID even for copied versions", async () => {
    const { dispatch } = setup();
    await dispatch(setFileVersion(file, "e1", 10));
    expect(mocks.version).toHaveBeenCalledExactlyOnceWith({ uri: file.path, file_id: file.id, version: "e1" }, "alice");
  });
});
