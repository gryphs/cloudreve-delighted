import { createRoot, Root } from "react-dom/client";
import { act } from "react-dom/test-utils";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FileResponse, FileType } from "../../../api/explorer";
import { useSidebarTarget } from "./useSidebarTarget";

const mocks = vi.hoisted(() => ({
  account: "alice",
  info: vi.fn(),
  state: { globalState: { sidebarOpen: true, sidebarTarget: undefined as FileResponse | undefined } },
  dispatch: (value: unknown) => value,
}));
vi.mock("../../../api/api", () => ({ getFileInfo: mocks.info }));
vi.mock("../../../redux/hooks", () => ({
  useAppDispatch: () => mocks.dispatch,
  useAppSelector: (select: (state: typeof mocks.state) => unknown) => select(mocks.state),
}));
vi.mock("../../../session", () => ({ default: { currentLoginOrNull: () => ({ user: { id: mocks.account } }) } }));

const file: FileResponse = {
  id: "A",
  name: "A.md",
  type: FileType.file,
  size: 12,
  created_at: "",
  updated_at: "",
  owned: true,
  capability: "first",
  path: "cloudreve://my/A.md",
};
const second = { ...file, id: "B", name: "B.md", path: "cloudreve://my/B.md", capability: "second" };
let root: Root;
let current: ReturnType<typeof useSidebarTarget>;
const Panel = () => {
  current = useSidebarTarget();
  return null;
};
const show = (target: FileResponse, open = true) =>
  act(async () => {
    mocks.state.globalState = { sidebarTarget: target, sidebarOpen: open };
    root.render(<Panel />);
  });

beforeEach(() => {
  mocks.info.mockReset();
  mocks.account = "alice";
  root = createRoot(document.createElement("div"));
});
afterEach(() => act(async () => root.unmount()));

describe("sidebar selection", () => {
  it("never applies late information or a prior metadata edit to a newly selected file", async () => {
    let finish!: (value: FileResponse) => void;
    const latest = { ...second, capability: "narrower", size: 456 };
    mocks.info.mockReturnValueOnce(new Promise((resolve) => (finish = resolve))).mockResolvedValueOnce(latest);
    await show(file);
    const staleEdit = current.setTarget;
    await show(second);
    await act(async () => {
      finish({ ...file, capability: "older" });
      staleEdit({ ...file, metadata: { note: "stale" } });
    });
    expect(current.target).toEqual(latest);
  });

  it("rejects a reused path and a response for another share of the same file", async () => {
    mocks.info.mockResolvedValueOnce({ ...file, id: "replacement" });
    await show(file);
    expect(current.unavailable).toBe(true);
    expect(current.target).toBeNull();
    mocks.info.mockResolvedValueOnce({ ...file, path: "cloudreve://other@share/A.md" });
    await show({ ...file, path: "cloudreve://link@share/A.md" });
    expect(current.target).toBeNull();
  });

  it("clears the selection on close or account change even with a pending response", async () => {
    let finish!: (value: FileResponse) => void;
    mocks.info.mockReturnValueOnce(new Promise((resolve) => (finish = resolve)));
    await show(file);
    mocks.account = "bob";
    await show(file);
    await act(async () => finish(file));
    expect(current.target).toBeNull();
    expect(mocks.info).toHaveBeenCalledOnce();
    mocks.info.mockResolvedValueOnce(second);
    await show(second);
    expect(current.target).toEqual(second);
    await show(second, false);
    expect(current.target).toBeNull();
  });
});
