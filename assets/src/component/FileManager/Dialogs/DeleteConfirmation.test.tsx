import type { PropsWithChildren, ReactNode } from "react";
import { createRoot, Root } from "react-dom/client";
import { act } from "react-dom/test-utils";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Metadata } from "../../../api/explorer";
import DeleteConfirmation from "./DeleteConfirmation";

const mocks = vi.hoisted(() => ({
  permission: true,
  accept: vi.fn(),
  cancel: vi.fn(),
  change: vi.fn(),
  current: {
    deleteFileModalOpen: true,
    deleteFileModalLoading: false,
    deleteFileModalPromiseId: "first",
    deleteFileModalSelected: [] as unknown[],
  },
}));
vi.mock("../../../redux/hooks", () => ({
  useAppDispatch: () => (value: unknown) => value,
  useAppSelector: (read: (state: unknown) => unknown) => read({ fileManager: [mocks.current] }),
}));
vi.mock("../../../redux/fileManagerSlice", () => ({ setFileDeleteModal: mocks.change }));
vi.mock("../../../redux/thunks/dialog", () => ({
  deleteDialogPromisePool: {
    first: { resolve: mocks.accept, reject: mocks.cancel },
    second: { resolve: mocks.accept, reject: mocks.cancel },
  },
}));
vi.mock("../../../session", () => ({
  default: {
    currentUserGroup: () => ({ trash_retention: 60 }),
    currentUserGroupPermission: () => ({ enabled: () => mocks.permission }),
  },
}));
vi.mock("../../../util/datetime", () => ({ formatDuration: () => "1m" }));
vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
  Trans: ({ i18nKey }: { i18nKey: string }) => <span>{i18nKey}</span>,
}));
vi.mock("../../Common/StyledComponents", () => ({
  SmallFormControlLabel: ({ control }: { control: ReactNode }) => <label>{control}</label>,
}));
vi.mock("../../Dialogs/DialogAccordion", () => ({ default: ({ children }: PropsWithChildren) => children }));
vi.mock("../../Dialogs/DraggableDialog", () => ({
  StyledDialogContentText: "div",
  default: ({
    children,
    title,
    onAccept,
    dialogProps,
  }: PropsWithChildren<{ title: ReactNode; onAccept: () => void; dialogProps: { onClose: () => void } }>) => (
    <>
      <button onClick={onAccept} id="accept" />
      <button onClick={dialogProps.onClose} id="cancel" />
      {title}
      {children}
    </>
  ),
}));
vi.mock("@mui/material", async (original) => ({
  ...(await original<typeof import("@mui/material")>()),
  Collapse: ({ in: visible, children }: PropsWithChildren<{ in: boolean }>) => (visible ? children : null),
  Tooltip: ({ children }: PropsWithChildren) => children,
}));

let host: HTMLDivElement;
let root: Root;
const render = () => act(async () => root.render(<DeleteConfirmation />));
const options = () => [...host.querySelectorAll<HTMLInputElement>("input")];
const toggle = (index: number) => act(async () => options()[index].click());
const click = (id: string) => act(async () => host.querySelector<HTMLButtonElement>("#" + id)!.click());

beforeEach(() => {
  vi.clearAllMocks();
  mocks.permission = true;
  mocks.current = {
    deleteFileModalOpen: true,
    deleteFileModalLoading: false,
    deleteFileModalPromiseId: "first",
    deleteFileModalSelected: [{ name: "A" }],
  };
  host = document.createElement("div");
  root = createRoot(host);
});
afterEach(() => act(async () => root.unmount()));

describe("delete confirmation", () => {
  it("never carries permanent deletion or unlink over to another prompt, even without an intermediate render", async () => {
    await render();
    await toggle(0);
    await toggle(1);
    expect(options().every((option) => option.checked)).toBe(true);
    await click("cancel");
    expect(mocks.cancel).toHaveBeenCalledOnce();
    mocks.current.deleteFileModalPromiseId = "second";
    mocks.current.deleteFileModalSelected = [{ name: "B" }, { name: "C" }];
    await render();
    expect(options()).toHaveLength(1);
    expect(options()[0].checked).toBe(false);
    await click("accept");
    expect(mocks.accept).toHaveBeenCalledExactlyOnceWith({ unlink: false, skip_soft_delete: false });
  });

  it("clears the hidden option as soon as the user turns off permanent deletion", async () => {
    await render();
    await toggle(0);
    await toggle(1);
    await toggle(0);
    await toggle(0);
    expect(options()[1].checked).toBe(false);
    await toggle(0);
    await click("accept");
    expect(mocks.accept).toHaveBeenCalledExactlyOnceWith({ unlink: false, skip_soft_delete: false });
  });

  it("checks advanced permission again on submit and blocks repeat clicks while pending", async () => {
    await render();
    await toggle(0);
    await toggle(1);
    mocks.permission = false;
    await click("accept");
    expect(mocks.accept).toHaveBeenCalledExactlyOnceWith({ unlink: false, skip_soft_delete: true });
    mocks.current.deleteFileModalLoading = true;
    await render();
    expect(options()).toHaveLength(1);
    expect(options()[0].disabled).toBe(true);
    await click("accept");
    await click("cancel");
    expect(mocks.accept).toHaveBeenCalledOnce();
    expect(mocks.cancel).not.toHaveBeenCalled();
  });

  it("retains the explicit permanent workflow for items already in the trash", async () => {
    mocks.current.deleteFileModalSelected = [
      { name: "Trash", metadata: { [Metadata.restore_uri]: "cloudreve://my/file" } },
    ];
    await render();
    expect(host.textContent).toContain("modals.deleteOneDescriptionHard");
    expect(options()).toHaveLength(1);
    await toggle(0);
    await click("accept");
    expect(mocks.accept).toHaveBeenCalledExactlyOnceWith({ unlink: true, skip_soft_delete: true });
  });
});
