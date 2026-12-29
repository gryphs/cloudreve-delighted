import { configureStore } from "@reduxjs/toolkit";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AppDispatch } from "../redux/store";
import { getFileEventTicket } from "./fileEvents";
import { Code, refreshToken } from "./request";

const mocks = vi.hoisted(() => ({
  request: vi.fn(),
  notify: vi.fn(),
  logout: vi.fn(),
  renew: vi.fn(),
  login: { user: { id: "alice" }, token: { refresh_token: "refresh", access_token: "old" } },
}));
vi.mock("axios", () => ({ default: { create: () => ({ request: mocks.request }) } }));
vi.mock("notistack", () => ({ enqueueSnackbar: mocks.notify }));
vi.mock("../component/Uploader/core/uploader/encrypt/blob", () => ({}));
vi.mock("../component/Common/Snackbar/snackbar", () => ({}));
vi.mock("../i18n", () => ({ default: { exists: () => false, t: (x: string) => x } }));
vi.mock("../redux/thunks/dialog", () => ({}));
vi.mock("../router", () => ({ router: { navigate: vi.fn() } }));
vi.mock("../session", () => ({
  default: {
    currentLoginOrNull: () => mocks.login,
    currentLogin: () => mocks.login,
    getAccessToken: async () => mocks.login.token.access_token,
    refreshToken: mocks.renew,
    signOutCurrent: mocks.logout,
  },
}));

const dispatch = configureStore({ reducer: () => ({}) }).dispatch as unknown as AppDispatch;
const ticket = () => dispatch(getFileEventTicket("alice", new AbortController().signal));
const ok = (data: unknown) => ({ data: { code: 0, data } });

beforeEach(() => {
  vi.resetAllMocks();
  mocks.login = { user: { id: "alice" }, token: { refresh_token: "refresh", access_token: "old" } };
  mocks.renew.mockImplementation((_, token) => (mocks.login.token = token));
});

describe("file event tickets", () => {
  it("renews an unbound legacy token once and sends credentials only in the POST requests", async () => {
    mocks.request
      .mockResolvedValueOnce(ok({ refresh: true }))
      .mockResolvedValueOnce(ok({ access_token: "new", refresh_token: "next" }))
      .mockResolvedValueOnce(ok({ ticket: "once" }));
    await expect(ticket()).resolves.toBe("once");
    const calls = mocks.request.mock.calls.map(([r]) => [r.method, r.url, r.headers.Authorization]);
    expect(calls).toEqual([
      ["POST", "/file/events/ticket", "Bearer old"],
      ["POST", "/session/token/refresh", undefined],
      ["POST", "/file/events/ticket", "Bearer new"],
    ]);
  });

  it.each([40019, Code.PermissionDenied, Code.CredentialInvalid, Code.CodeLoginRequired, Code.NodeFound])(
    "does not start polling, sign out, or show an error on code %s",
    async (code) => {
      mocks.request.mockResolvedValueOnce({ data: { code, msg: "denied" } });
      await expect(ticket()).resolves.toBeUndefined();
      expect(mocks.logout).not.toHaveBeenCalled();
      expect(mocks.notify).not.toHaveBeenCalled();
    },
  );

  it("shares an in-flight renewal but cannot write its result into a new login to the same account", async () => {
    let finish!: (data: unknown) => void;
    mocks.request.mockReturnValueOnce(new Promise((resolve) => (finish = resolve)));
    const results = Promise.allSettled([dispatch(refreshToken()), dispatch(refreshToken())]);
    expect(mocks.request).toHaveBeenCalledOnce();
    mocks.login = { ...mocks.login };
    finish(ok({ access_token: "different" }));
    expect((await results).every((item) => item.status === "rejected")).toBe(true);
    expect(mocks.renew).not.toHaveBeenCalled();
  });

  it("does not sign out a new login if the previous renewal was rejected", async () => {
    let finish!: (data: unknown) => void;
    mocks.request.mockReturnValueOnce(new Promise((resolve) => (finish = resolve)));
    const result = dispatch(refreshToken());
    mocks.login = { ...mocks.login };
    finish({ data: { code: Code.CredentialInvalid, msg: "denied" } });
    await expect(result).rejects.toThrow("Session changed");
    expect(mocks.logout).not.toHaveBeenCalled();
  });
});
