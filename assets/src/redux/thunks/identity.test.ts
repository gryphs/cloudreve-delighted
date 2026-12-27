import { configureStore } from "@reduxjs/toolkit";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { FileResponse, FileType, Metadata, ViewerType } from "../../api/explorer";
import { AppError } from "../../api/request";
import fileManager, { applyListResponse, clearSessionCache, setSelected } from "../fileManagerSlice";
import globalState, {
  closeCodeViewer,
  closeSaveAsDialog,
  closeStaleVersionDialog,
  resetDialogs,
} from "../globalStateSlice";
import type { AppDispatch } from "../store";
import { cancelSaveDialogs, saveAsDialogPromisePool, staleVersionDialogPromisePool } from "./dialog";
import {
  openViewer,
  saveCode,
  saveDrawIO,
  saveExcalidraw,
  saveImage,
  saveMarkdown,
  savePhotopea,
  switchToImageEditor,
} from "./viewer";

const mocks = vi.hoisted(() => ({
  info: vi.fn(),
  refresh: vi.fn(),
  update: vi.fn(),
  notice: vi.fn(),
  account: "alice",
}));
vi.mock("../../api/api", () => ({ getFileInfo: mocks.info, sendUpdateFile: mocks.update }));
vi.mock("../../api/request", () => ({
  Code: { StaleVersion: 40076, FileIdentityConflict: 409, AlreadyExists: 40004 },
  AppError: class extends Error {
    constructor(public response: { code: number }) {
      super("conflict");
    }
    get code() {
      return this.response.code;
    }
  },
}));
vi.mock("../../component/Common/Snackbar/snackbar", () => ({ DefaultCloseAction: vi.fn() }));
vi.mock("../../component/FileManager/ContextMenu/useActionDisplayOpt", () => ({}));
vi.mock("../../component/FileManager/FileManager", () => ({ FileManagerIndex: { main: 0, selector: 1 } }));
vi.mock("../../component/FileManager/TopBar/ViewOptionPopover", () => ({ MinPageSize: 50 }));
vi.mock("../../component/Uploader/core", () => ({}));
vi.mock("../../session", () => ({
  UserSettings: {},
  default: {
    currentLoginOrNull: () => (mocks.account ? { user: { id: mocks.account } } : null),
    getWithFallback: () => undefined,
    get: () => undefined,
  },
}));
vi.mock("../../util", () => ({
  dataUrlToBytes: async () => new Uint8Array([9]),
  getFileLinkedUri: (file: FileResponse) => file.metadata?.[Metadata.share_redirect] ?? file.path,
}));
vi.mock("../siteConfigSlice", () => ({ Viewers: {}, ViewersByID: {} }));
vi.mock("./file", () => ({ refreshSingleFileSymbolicLinks: mocks.refresh, validateFileNamePure: () => undefined }));
vi.mock("./filemanager", () => ({}));
vi.mock("./workspace", () => ({ recordWorkspaceOpen: () => ({ type: "test/open" }) }));
vi.mock("notistack", () => ({ enqueueSnackbar: mocks.notice }));

const file: FileResponse = {
  id: "A",
  type: FileType.file,
  name: "notes.txt",
  path: "cloudreve://my/notes.txt",
  created_at: "",
  updated_at: "",
  size: 12,
  primary_entity: "v1",
  owned: true,
};
const revised = { ...file, primary_entity: "v2", size: 42, updated_at: "today" };
const copy = { ...revised, id: "C", name: "copy.txt", path: "cloudreve://my/copy.txt" };
const replaced = { ...file, id: "B" };
const conflict = (code: number) => () => Promise.reject(new AppError({ code, msg: "failure", data: null }));
function setup() {
  const store = configureStore({ reducer: { fileManager, globalState } });
  const dispatch = store.dispatch as unknown as AppDispatch;
  const open = async (id = "monaco", target = file, version?: string) => {
    await dispatch(
      openViewer(target, { id, type: ViewerType.builtin, display_name: id, icon: "", exts: [] }, target.size, version),
    );
  };
  const globals = () => store.getState().globalState;
  const respond = async (identity: boolean, answer?: { overwrite?: boolean; saveAs?: string }) => {
    await vi.waitFor(() => expect(globals().staleVersionDialogOpen).toBe(true));
    expect(globals().staleFileIdentity).toBe(identity);
    const prompt = staleVersionDialogPromisePool[globals().staleVersionPromiseId!];
    dispatch(closeStaleVersionDialog());
    if (answer) prompt.resolve(answer);
    else prompt.reject("cancel");
  };
  const choose = async (name?: string) => {
    await vi.waitFor(() => expect(globals().saveAsDialogOpen).toBe(true));
    const prompt = saveAsDialogPromisePool[globals().saveAsPromiseId!];
    dispatch(closeSaveAsDialog());
    if (name) prompt.resolve({ uri: "cloudreve://my", name });
    else prompt.reject("cancel");
  };
  return { dispatch, open, globals, respond, choose, getState: store.getState };
}

beforeEach(() => {
  vi.resetAllMocks();
  mocks.account = "alice";
  mocks.update.mockReturnValue(() => Promise.resolve(revised));
  mocks.refresh.mockImplementation((file: FileResponse) => () => Promise.resolve(file));
});

describe("editor write identity", () => {
  it.each(["monaco", "markdown", "excalidraw", "drawio", "photopea", "image"])(
    "pins %s writes to the original object, version and account",
    async (kind) => {
      const { open, dispatch, globals } = setup();
      await open(kind);
      if (kind === "image") await dispatch(switchToImageEditor(file));
      const save = () => {
        switch (kind) {
          case "monaco":
            return dispatch(saveCode("text", file));
          case "markdown":
            return dispatch(saveMarkdown("text", file));
          case "excalidraw":
            return dispatch(saveExcalidraw("text", file));
          case "drawio":
            return dispatch(saveDrawIO("text", file));
          case "photopea":
            return dispatch(savePhotopea(new ArrayBuffer(4), file));
          default:
            return dispatch(saveImage(file.name, "data", file));
        }
      };
      expect(await save()).toBeTruthy();
      expect(mocks.update).toHaveBeenCalledExactlyOnceWith(
        { uri: file.path, file_id: "A", previous: "v1" },
        expect.anything(),
        "alice",
      );
      if (kind === "image") expect(globals().imageEditor).toBeUndefined();
      if (kind === "drawio") {
        await dispatch(saveDrawIO("second", globals().drawIOViewer!.file));
        expect(mocks.update).toHaveBeenLastCalledWith(
          { uri: file.path, file_id: "A", previous: "v2" },
          "second",
          "alice",
        );
      }
    },
  );

  it("uses the actual shortcut target ID and account, including an anonymous share", async () => {
    mocks.account = "";
    const { open, dispatch, globals } = setup();
    const linked = {
      ...file,
      id: "target",
      owned: false,
      path: "cloudreve://s:password@share/target.txt",
      primary_entity: "target-version",
    };
    const shortcut = { ...file, id: "shortcut", metadata: { [Metadata.share_redirect]: linked.path } };
    mocks.info.mockReturnValue(() => Promise.resolve(linked));
    mocks.update.mockReturnValue(() => Promise.resolve({ ...linked, primary_entity: "saved" }));
    await open("monaco", shortcut);
    expect(globals().codeViewer?.file.id).toBe("target");
    expect(await dispatch(saveCode("wrong", shortcut))).toBe(false);
    expect(await dispatch(saveCode("draft", globals().codeViewer!.file))).toBe(true);
    expect(mocks.update).toHaveBeenCalledExactlyOnceWith(
      { uri: linked.path, file_id: "target", previous: "target-version" },
      "draft",
      null,
    );
  });

  it("keeps the ID through an overwrite and disallows overwriting the replacement on a second conflict", async () => {
    const { open, dispatch, globals, respond } = setup();
    await open();
    mocks.update.mockReturnValueOnce(conflict(40076)).mockReturnValueOnce(conflict(409));
    const save = dispatch(saveCode("draft", file));
    await respond(false, { overwrite: true });
    await respond(true, { overwrite: true });
    expect(await save).toBe(false);
    expect(mocks.update).toHaveBeenCalledTimes(2);
    expect(mocks.update).toHaveBeenLastCalledWith({ uri: file.path, file_id: file.id }, "draft", "alice");
    expect(globals().codeViewer).toMatchObject({ open: true, file, version: "v1" });
    expect(mocks.notice).not.toHaveBeenCalled();
    expect(Object.keys(staleVersionDialogPromisePool)).toHaveLength(0);
  });

  it("retains the editor on cancellation and saves a copy exclusively when requested", async () => {
    const { open, dispatch, globals, respond } = setup();
    await open();
    mocks.update
      .mockReturnValueOnce(conflict(409))
      .mockReturnValueOnce(conflict(409))
      .mockReturnValueOnce(() => Promise.resolve(copy));
    const cancelled = dispatch(saveCode("draft", file));
    await respond(true);
    expect(await cancelled).toBe(false);
    expect(globals().codeViewer?.file).toBe(file);
    const save = dispatch(saveCode("draft", file));
    await respond(true, { saveAs: copy.path });
    expect(await save).toBe(true);
    expect(mocks.update).toHaveBeenLastCalledWith({ uri: copy.path, create_only: true }, "draft", "alice");
    expect(globals().codeViewer).toMatchObject({ file: copy, version: "v2" });
    mocks.update.mockReturnValueOnce(() => Promise.resolve({ ...copy, primary_entity: "v3" }));
    await dispatch(saveCode("next", globals().codeViewer!.file));
    expect(mocks.update).toHaveBeenLastCalledWith({ uri: copy.path, file_id: "C", previous: "v2" }, "next", "alice");
  });

  it("reopens Save As when another file took the chosen name without falling back to overwrite", async () => {
    const { open, dispatch, globals, choose } = setup();
    await open();
    mocks.update.mockReturnValueOnce(conflict(40004)).mockReturnValueOnce(() => Promise.resolve(copy));
    const save = dispatch(saveCode("draft", file, "v1", true));
    await choose(file.name);
    await vi.waitFor(() => expect(globals().saveAsConflictPath).toBe(file.path));
    await choose(copy.name);
    expect(await save).toBe(true);
    expect(mocks.update.mock.calls.map(([request]) => request)).toEqual([
      { uri: file.path, create_only: true },
      { uri: copy.path, create_only: true },
    ]);
    expect(Object.keys(saveAsDialogPromisePool)).toHaveLength(0);
  });

  it("does not close the image editor on conflict and does not send the original ID for a renamed export", async () => {
    const { open, dispatch, globals, respond } = setup();
    await open("image");
    await dispatch(switchToImageEditor(file));
    mocks.update.mockReturnValueOnce(conflict(409)).mockReturnValueOnce(() => Promise.resolve(copy));
    const save = dispatch(saveImage(file.name, "data", file));
    await respond(true);
    expect(await save).toBe(false);
    expect(globals().imageEditor?.open).toBe(true);
    expect(await dispatch(saveImage(copy.name, "data", file))).toBe(true);
    expect(mocks.update).toHaveBeenLastCalledWith({ uri: copy.path, create_only: true }, expect.anything(), "alice");
  });

  it("drops pending writes after a session reset, including a return to the same account", async () => {
    const { open, dispatch, respond } = setup();
    await open();
    mocks.update.mockReturnValueOnce(conflict(40076));
    const save = dispatch(saveCode("draft", file));
    dispatch(clearSessionCache({ index: 0, value: undefined }));
    expect(await save).toBe(false);
    expect(await dispatch(saveCode("draft", file))).toBe(false);
    await open();
    mocks.update.mockReturnValueOnce(conflict(40076));
    const retry = dispatch(saveCode("draft", file));
    await vi.waitFor(() => expect(Object.keys(staleVersionDialogPromisePool)).toHaveLength(1));
    mocks.account = "bob";
    await respond(false, { overwrite: true });
    expect(await retry).toBe(false);
    expect(mocks.update).toHaveBeenCalledTimes(2);
  });

  it("cancels the folder prompt on account change and never starts a write", async () => {
    const { open, dispatch } = setup();
    await open();
    const save = dispatch(saveCode("draft", file, "v1", true));
    cancelSaveDialogs();
    dispatch(resetDialogs());
    expect(await save).toBe(false);
    expect(mocks.update).not.toHaveBeenCalled();
    expect(Object.keys(saveAsDialogPromisePool)).toHaveLength(0);
  });

  it("ignores an old shortcut resolution and a late save after opening a different document", async () => {
    const { open, dispatch, globals } = setup();
    let finish!: (f: FileResponse) => void;
    mocks.info.mockReturnValue(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    const shortcut = open("monaco", {
      ...file,
      id: "link",
      metadata: { [Metadata.share_redirect]: "cloudreve://key@share/file" },
    });
    await vi.waitFor(() => expect(mocks.info).toHaveBeenCalledOnce());
    await open();
    finish(replaced);
    await shortcut;
    expect(globals().codeViewer?.file).toBe(file);
    mocks.update.mockReturnValueOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    const save = dispatch(saveCode("draft", file));
    expect(await dispatch(saveCode("duplicate", file))).toBe(false);
    dispatch(closeCodeViewer());
    await open("monaco", replaced);
    finish(revised);
    expect(await save).toBe(false);
    expect(globals().codeViewer?.file).toBe(replaced);
    expect(mocks.notice).not.toHaveBeenCalled();
  });

  it("leaves a replacement row and selection intact after a delayed success", async () => {
    const { open, dispatch, getState } = setup();
    await open();
    const save = dispatch(saveCode("draft", file));
    dispatch(
      applyListResponse({
        index: 0,
        value: {
          files: [replaced],
          props: { max_page_size: 100, order_by_options: [], order_direction_options: [] },
          pagination: { page: 0, page_size: 30, is_cursor: true },
        },
      }),
    );
    dispatch(setSelected({ index: 0, value: [replaced] }));
    expect(await save).toBe(true);
    expect(getState().fileManager[0].list?.files).toEqual([replaced]);
    expect(getState().fileManager[0].selected[file.path]).toEqual(replaced);
  });
});
