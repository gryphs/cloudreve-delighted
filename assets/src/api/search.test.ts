import { configureStore } from "@reduxjs/toolkit";
import { describe, expect, it, vi } from "vitest";
import type { AppDispatch } from "../redux/store";
import { getFileList, sendFullTextSearch } from "./api";

const request = vi.hoisted(() => vi.fn(() => ({ type: "test/request" })));
vi.mock("./request", () => ({ send: request, defaultOpts: {} }));
vi.mock("../component/Uploader/core/uploader/encrypt/blob.ts", () => ({}));
vi.mock("../i18n.ts", () => ({}));

const store = configureStore({ reducer: () => ({}) });
const dispatch = store.dispatch as unknown as AppDispatch;

describe("search requests", () => {
  it("requests a JSON page explicitly, including follow-up cursors", async () => {
    const params = { uri: "cloudreve://my/d?category=document&name=Budget", next_page_token: "older" };
    await dispatch(getFileList(params));
    expect(request).toHaveBeenLastCalledWith(
      "/file",
      { headers: { Accept: "application/json" }, method: "GET", params },
      expect.any(Object),
    );
  });

  it("passes the cancellation signal with encoded full-text pagination", async () => {
    const controller = new AbortController();
    await dispatch(sendFullTextSearch("Budget & Q1", 23, controller.signal));
    expect(request).toHaveBeenLastCalledWith(
      "/file/search",
      { method: "GET", params: new URLSearchParams({ query: "Budget & Q1", offset: "23" }), signal: controller.signal },
      expect.objectContaining({ bypassSnackbar: expect.any(Function) }),
    );
  });
});
