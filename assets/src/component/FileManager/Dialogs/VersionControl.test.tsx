import type { PropsWithChildren } from "react";
import { createRoot, Root } from "react-dom/client";
import { act } from "react-dom/test-utils";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { EntityType, FileResponse, FileType } from "../../../api/explorer";
import VersionControl from "./VersionControl";

const mocks = vi.hoisted(() => ({
  account: "alice",
  info: vi.fn(),
  remove: vi.fn(),
  set: vi.fn(),
  confirm: vi.fn(),
  capacity: vi.fn(),
  state: {
    globalState: { versionControlDialogOpen: true, versionControlDialogFile: undefined as FileResponse | undefined },
  },
  dispatch: (value: unknown) => value,
}));
vi.mock("../../../api/api", () => ({ getFileInfo: mocks.info, deleteVersion: mocks.remove }));
vi.mock("../../../redux/hooks", () => ({
  useAppDispatch: () => mocks.dispatch,
  useAppSelector: (select: (state: typeof mocks.state) => unknown) => select(mocks.state),
}));
vi.mock("../../../redux/globalStateSlice", () => ({}));
vi.mock("../../../redux/thunks/dialog", () => ({ confirmOperation: mocks.confirm }));
vi.mock("../../../redux/thunks/file", () => ({ setFileVersion: mocks.set }));
vi.mock("../../../redux/thunks/filemanager", () => ({ updateUserCapacity: mocks.capacity }));
vi.mock("../../../redux/thunks/download", () => ({}));
vi.mock("../../../redux/thunks/viewer", () => ({}));
vi.mock("../../../session", () => ({ default: { currentLoginOrNull: () => ({ user: { id: mocks.account } }) } }));
vi.mock("../../../util", () => ({ sizeToString: (n: number) => n + " B" }));
vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock("../../Common/AutoHeight", () => ({ default: ({ children }: PropsWithChildren) => children }));
vi.mock("../../Common/TimeBadge", () => ({ default: () => null }));
vi.mock("../../Common/StyledComponents", () => ({ StyledTableContainerPaper: "div", NoWrapTableCell: "th" }));
vi.mock("../../Common/User/UserAvatar", () => ({ AnonymousUser: {} }));
vi.mock("../../Common/User/UserBadge", () => ({ default: () => null }));
vi.mock("../../Dialogs/DraggableDialog", () => ({ default: ({ children }: PropsWithChildren) => children }));
vi.mock("../ContextMenu/ContextMenu", () => ({
  SquareMenuItem: ({ children, onClick }: PropsWithChildren<{ onClick: () => void }>) => (
    <button onClick={onClick}>{children}</button>
  ),
}));
vi.mock("../FileManager", () => ({ FileManagerIndex: { main: 0 } }));
vi.mock("../Sidebar/BasicInfo", () => ({}));
vi.mock("@mui/material", async (original) => ({
  ...(await original<typeof import("@mui/material")>()),
  Menu: ({ children, open }: PropsWithChildren<{ open: boolean }>) => (open ? children : null),
}));

const file: FileResponse = {
  id: "A",
  name: "A.txt",
  type: FileType.file,
  size: 12,
  created_at: "",
  updated_at: "",
  owned: true,
  path: "cloudreve://my/A.txt",
  primary_entity: "current",
  extended_info: {
    storage_used: 35,
    entities: [
      { id: "current", type: EntityType.version, created_at: "today", size: 12 },
      { id: "previous", type: EntityType.version, created_at: "yesterday", size: 23 },
      { id: "thumb", type: EntityType.thumbnail, created_at: "today", size: 47 },
    ],
  },
};
const replacement = { ...file, id: "B" };
let root: Root;
let host: HTMLDivElement;
const show = (target: FileResponse, open = true) =>
  act(async () => {
    mocks.state.globalState = { versionControlDialogFile: target, versionControlDialogOpen: open };
    root.render(<VersionControl />);
  });
const find = (label: string) =>
  [...host.querySelectorAll("button")].find(
    (item) => item.textContent === label || item.getAttribute("aria-label")?.includes(label),
  );
const click = (name: string) =>
  act(async () => {
    const item = find(name);
    if (!item) throw new Error("Missing button: " + name);
    item.click();
  });

beforeEach(() => {
  for (const mock of Object.values(mocks)) if (vi.isMockFunction(mock)) mock.mockReset();
  mocks.account = "alice";
  mocks.info.mockResolvedValue(file);
  mocks.confirm.mockResolvedValue(undefined);
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

describe("version control", () => {
  it("never displays a same-path replacement and restores keyboard focus after a retry", async () => {
    mocks.info.mockResolvedValueOnce(replacement);
    await show(file);
    expect(host.textContent).toContain("workspace.unavailable");
    expect(host.textContent).not.toContain("23 B");
    await click("uploader.retry");
    expect(host.textContent).toContain("23 B");
    expect(host.textContent).not.toContain("47 B");
    expect(document.activeElement).toBe(find("12 B"));
    await click("12 B");
    expect(find("fileManager.delete")).toBeUndefined();
  });

  it("ignores an earlier response when the target or account changes", async () => {
    let finish!: (file: FileResponse) => void;
    mocks.info
      .mockReturnValueOnce(new Promise((resolve) => (finish = resolve)))
      .mockResolvedValueOnce({ ...replacement, extended_info: undefined });
    await show(file);
    await show(replacement);
    await act(async () => finish(file));
    expect(host.textContent).toContain("setting.listEmpty");
    expect(host.textContent).not.toContain("23 B");
    mocks.account = "bob";
    await show(replacement);
    expect(host.textContent).toBe("");
  });

  it.each([
    replacement,
    { ...file, owned: false },
    { ...file, path: "cloudreve://my/other.txt" },
    { ...file, primary_entity: "previous" },
  ])("refuses stale changes after confirmation if the file, permissions, path or primary changed", async (changed) => {
    mocks.info.mockResolvedValueOnce(file).mockResolvedValueOnce(changed);
    await show(file);
    await click("23 B");
    await click("fileManager.delete");
    expect(mocks.info).toHaveBeenCalledTimes(2);
    expect(mocks.remove).not.toHaveBeenCalled();
    expect(host.textContent).toContain("workspace.unavailable");
  });

  it("never confirms or applies a deletion to another selection", async () => {
    let finish!: () => void;
    mocks.confirm.mockReturnValueOnce(new Promise<void>((resolve) => (finish = resolve)));
    await show(file);
    await click("23 B");
    await click("fileManager.delete");
    await show(file, false);
    await act(async () => finish());
    expect(mocks.info).toHaveBeenCalledOnce();
    expect(mocks.remove).not.toHaveBeenCalled();
  });

  it("does not mutate on cancellation and pins a confirmed deletion to both IDs", async () => {
    mocks.confirm.mockRejectedValueOnce(new Error("cancelled"));
    await show(file);
    await click("23 B");
    await click("fileManager.delete");
    expect(mocks.remove).not.toHaveBeenCalled();
    await click("23 B");
    await click("fileManager.delete");
    expect(mocks.remove).toHaveBeenCalledExactlyOnceWith(
      { uri: file.path, file_id: file.id, version: "previous" },
      "alice",
    );
    expect(mocks.capacity).toHaveBeenCalledExactlyOnceWith(0);
    expect(host.textContent).not.toContain("23 B");
    expect(document.activeElement).toBe(find("12 B"));
  });

  it("passes the verified version size when changing the primary version", async () => {
    await show(file);
    await click("23 B");
    await click("fileManager.setAsCurrent");
    expect(mocks.set).toHaveBeenCalledExactlyOnceWith(file, "previous", 23);
    await click("23 B");
    expect(find("fileManager.delete")).toBeUndefined();
  });
});
