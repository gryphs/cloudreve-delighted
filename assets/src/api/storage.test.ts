import { describe, expect, it, vi } from "vitest";
import { getStorageUsage, getWorkspace } from "./workspace";

const send = vi.hoisted(() => vi.fn());
vi.mock("./request", () => ({ send, defaultOpts: {} }));

describe("storage requests", () => {
  it.each(["largest", "versions"] as const)("sends the %s sort with its own filter and cursor", (view) => {
    const { signal } = new AbortController();
    getWorkspace(view, "报告 & 100%", "more", signal);
    expect(send).toHaveBeenLastCalledWith(
      "/file/workspace",
      { method: "GET", signal, params: { view, page_size: 30, next_page_token: "more", q: "报告 & 100%" } },
      expect.objectContaining({ bypassSnackbar: expect.any(Function) }),
    );
  });

  it("requests a separate read-only analysis without an account or a path", () => {
    const { signal } = new AbortController();
    getStorageUsage(signal);
    expect(send).toHaveBeenLastCalledWith(
      "/file/workspace/storage",
      { method: "GET", signal },
      expect.objectContaining({ bypassSnackbar: expect.any(Function) }),
    );
  });
});
