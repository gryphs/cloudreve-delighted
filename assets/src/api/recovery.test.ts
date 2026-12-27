import { configureStore } from "@reduxjs/toolkit";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AppDispatch } from "../redux/store";
import { deleteVersion, sendDeleteFiles, sendRestoreFile, sendUpdateFile, setCurrentVersion } from "./api";

const mocks = vi.hoisted(() => ({
  request: vi.fn(),
  notify: vi.fn(),
  lock: vi.fn(),
  details: vi.fn(),
  account: "alice",
  token: vi.fn(),
  logout: vi.fn(),
}));
vi.mock("axios", () => ({ default: { create: () => ({ request: mocks.request }) } }));
vi.mock("notistack", () => ({ enqueueSnackbar: mocks.notify }));
vi.mock("../component/Uploader/core/uploader/encrypt/blob.ts", () => ({}));
vi.mock("../component/Common/Snackbar/snackbar", () => ({
  ErrorListDetailAction: mocks.details,
  DefaultCloseAction: vi.fn(),
}));
vi.mock("../i18n", () => ({ default: { exists: () => false, t: (x: string) => x } }));
vi.mock("../redux/thunks/dialog", () => ({ openLockConflictDialog: mocks.lock }));
vi.mock("../router", () => ({ router: { navigate: vi.fn() } }));
vi.mock("../session", () => ({
  default: {
    currentLoginOrNull: () => (mocks.account ? { user: { id: mocks.account } } : null),
    getAccessToken: mocks.token,
    signOutCurrent: mocks.logout,
  },
}));

const dispatch = configureStore({ reducer: () => ({}) }).dispatch as unknown as AppDispatch;
const uri = "cloudreve://trash/abc";
const restore = { uris: [uri], report: true, dst: "cloudreve://my" };
const deletion = { uris: ["cloudreve://my/abc"], file_ids: ["A"], report: true };
const result = { trashed: [{ path: uri, id: "A" }] };
beforeEach(() => {
  vi.clearAllMocks();
  mocks.account = "alice";
  mocks.token.mockResolvedValue("token");
  mocks.request.mockResolvedValue({ data: { code: 0, data: result } });
});

describe("recovery API", () => {
  it.each([
    [{ uri: "cloudreve://my/a", file_id: "A", previous: "e1" }, 40076],
    [{ uri: "cloudreve://my/a", file_id: "A" }, 409],
    [{ uri: "cloudreve://my/b", create_only: true }, 40004],
  ] as const)("sends the guarded content query and defers conflicts to the editor", async (params, code) => {
    mocks.request.mockResolvedValueOnce({ data: { code, msg: "conflict" } });
    await expect(dispatch(sendUpdateFile(params, "draft", "alice"))).rejects.toMatchObject({ code });
    expect(mocks.request).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        url: "/file/content",
        method: "PUT",
        params,
        data: "draft",
      }),
    );
    expect(mocks.notify).not.toHaveBeenCalled();
  });

  it("reports unrelated editor errors normally", async () => {
    mocks.request.mockResolvedValueOnce({ data: { code: 403, msg: "denied" } });
    await expect(
      dispatch(sendUpdateFile({ uri: "cloudreve://my/a", file_id: "A" }, "draft", "alice")),
    ).rejects.toMatchObject({ code: 403 });
    expect(mocks.notify).toHaveBeenCalledOnce();
  });

  it("sends an optional report and returns the server receipt", async () => {
    expect(await dispatch(sendDeleteFiles(deletion, "alice"))).toEqual(result);
    expect(mocks.request).toHaveBeenLastCalledWith(
      expect.objectContaining({ url: "/file", method: "DELETE", data: deletion }),
    );
  });

  it("preserves 40081, its per-item errors and the receipt for a single item", async () => {
    const response = {
      code: 40081,
      msg: "partial",
      data: { restored: [] },
      aggregated_error: { [uri]: { code: 409, msg: "exists" } },
    };
    mocks.request.mockResolvedValueOnce({ data: response });
    await expect(dispatch(sendRestoreFile(restore, "alice"))).rejects.toMatchObject({
      code: 40081,
      response,
      aggregatedError: response.aggregated_error,
    });
    expect(mocks.request).toHaveBeenCalledWith(
      expect.objectContaining({ url: "/file/restore", method: "POST", data: restore }),
    );
    expect(mocks.notify).not.toHaveBeenCalled();
  });

  it("keeps the existing unwrapped single error for unreported deletion", async () => {
    mocks.request.mockResolvedValueOnce({
      data: { code: 40081, msg: "partial", aggregated_error: { [uri]: { code: 403, msg: "forbidden" } } },
    });
    await expect(dispatch(sendDeleteFiles({ uris: [uri] }))).rejects.toMatchObject({ code: 403 });
  });

  it("does not submit with a new account during token acquisition", async () => {
    mocks.token.mockImplementationOnce(async () => {
      mocks.account = "bob";
      return "wrong";
    });
    await expect(dispatch(sendRestoreFile(restore, "alice"))).rejects.toThrow("Session changed");
    expect(mocks.request).not.toHaveBeenCalled();
    expect(mocks.notify).not.toHaveBeenCalled();
  });

  it("never retries a lock conflict under another login", async () => {
    mocks.request.mockResolvedValueOnce({ data: { code: 40073, msg: "locked", data: [] } });
    mocks.lock.mockReturnValueOnce(async () => {
      mocks.account = "bob";
    });
    await expect(dispatch(sendDeleteFiles(deletion, "alice"))).rejects.toMatchObject({ code: 40073 });
    expect(mocks.request).toHaveBeenCalledOnce();
    expect(mocks.notify).not.toHaveBeenCalled();
  });

  it("pins a guest deletion during login", async () => {
    mocks.account = "";
    mocks.token.mockImplementationOnce(async () => {
      mocks.account = "alice";
      return "new login";
    });
    await expect(
      dispatch(sendDeleteFiles({ uris: ["cloudreve://link@share/a"], file_ids: ["A"] }, null)),
    ).rejects.toThrow("Session changed");
    expect(mocks.request).not.toHaveBeenCalled();
  });

  it.each([setCurrentVersion, deleteVersion])("pins a version mutation during lock retries", async (mutate) => {
    mocks.request.mockResolvedValueOnce({ data: { code: 40073, msg: "locked", data: [] } });
    mocks.lock.mockReturnValueOnce(async () => {
      mocks.account = "bob";
    });
    const body = { uri: "cloudreve://my/a", file_id: "A", version: "older" };
    await expect(dispatch(mutate(body, "alice"))).rejects.toMatchObject({ code: 40073 });
    expect(mocks.request).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ data: body }));
    expect(mocks.notify).not.toHaveBeenCalled();
  });

  it("ignores an old unauthorized response without signing out the new account", async () => {
    mocks.request.mockImplementationOnce(async () => {
      mocks.account = "bob";
      return { data: { code: 401 } };
    });
    await expect(dispatch(sendRestoreFile(restore, "alice"))).rejects.toThrow("Session changed");
    expect(mocks.logout).not.toHaveBeenCalled();
    expect(mocks.notify).not.toHaveBeenCalled();
  });
});
