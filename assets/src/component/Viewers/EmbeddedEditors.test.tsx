import type { PropsWithChildren } from "react";
import { createRoot, Root } from "react-dom/client";
import { act } from "react-dom/test-utils";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import DrawIOViewer from "./DrawIO/DrawIOViewer";
import Photopea from "./Photopea/Photopea";

const mocks = vi.hoisted(() => ({
  save: vi.fn(),
  saveImage: vi.fn(),
  imageUrl: vi.fn(),
  info: vi.fn(),
  read: vi.fn(),
  close: vi.fn(),
  source: {
    file: { id: "A", name: "file.drawio", path: "cloudreve://my/file.drawio", primary_entity: "v1" },
    open: true,
    editSession: { id: 1 },
    version: undefined as string | undefined,
  },
  dispatch: (value: unknown) => value,
}));
vi.mock("../../redux/hooks", () => ({
  useAppDispatch: () => mocks.dispatch,
  useAppSelector: (read: (state: unknown) => unknown) =>
    read({
      globalState: { drawIOViewer: mocks.source, photopeaViewer: mocks.source },
      siteConfig: { basic: { config: {} } },
    }),
}));
vi.mock("../../redux/thunks/viewer", () => ({ saveDrawIO: mocks.save, savePhotopea: mocks.saveImage }));
vi.mock("../../redux/thunks/file", () => ({ getEntityContent: mocks.read }));
vi.mock("../../redux/globalStateSlice", () => ({ closeDrawIOViewer: mocks.close, closePhotopeaViewer: mocks.close }));
vi.mock("../../api/api", () => ({ getFileInfo: mocks.info, getFileEntityUrl: mocks.imageUrl }));
vi.mock("../../session", () => ({ default: {} }));
vi.mock("../../util", () => ({
  fileExtension: (name: string) => name.split(".").pop(),
  getFileLinkedUri: (file: { path: string }) => file.path,
}));
vi.mock("../../util/datetime", () => ({ formatLocalTime: () => "now" }));
vi.mock("./ViewerDialog", () => ({
  default: ({ children }: PropsWithChildren) => children,
  ViewerLoading: () => null,
}));
vi.mock("../FileManager/ContextMenu/ContextMenu", () => ({ SquareMenuItem: () => null }));
vi.mock("../FileManager/ContextMenu/useActionDisplayOpt", () => ({ default: () => ({}), canUpdate: () => true }));
vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock("i18next", () => ({ default: { t: (key: string) => key } }));

vi.mock("./Photopea/SaveAsNewFormat", () => ({ default: () => null }));
let host: HTMLDivElement;
let root: Root;
const origin = "https://embed.diagrams.net";
const mount = () => act(async () => root.render(<DrawIOViewer />));
const frame = () => host.querySelector("iframe")!.contentWindow!;
const message = (data: unknown, from = origin, source = frame()) =>
  act(async () => {
    window.dispatchEvent(new MessageEvent("message", { source, origin: from, data: JSON.stringify(data) }));
  });
beforeEach(() => {
  vi.clearAllMocks();
  mocks.source = {
    file: { id: "A", name: "file.drawio", path: "cloudreve://my/file.drawio", primary_entity: "v1" },
    open: true,
    editSession: { id: 1 },
    version: undefined,
  };
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});
describe("embedded editor", () => {
  it("takes messages from its own frame and origin only, then waits for the server before clearing modified", async () => {
    await mount();
    const post = vi.spyOn(frame(), "postMessage").mockImplementation(() => {});
    const save = { event: "save", xml: "draft" };
    await message(save, "https://other.invalid");
    await message(save, origin, window);
    expect(mocks.save).not.toHaveBeenCalled();
    let done!: (value: unknown) => void;
    mocks.save.mockReturnValueOnce(
      new Promise((resolve) => {
        done = resolve;
      }),
    );
    await message(save);
    expect(mocks.save).toHaveBeenCalledExactlyOnceWith("draft", mocks.source.file, false);
    expect(post).not.toHaveBeenCalled();
    await act(async () => done(undefined));
    expect(JSON.parse(post.mock.calls[0][0])).toMatchObject({ modified: true, message: "fileIdentity.unsaved" });
    expect(post.mock.calls[0][1]).toBe(origin);
    mocks.source = { ...mocks.source, file: { ...mocks.source.file, primary_entity: "v2" } };
    await mount();
    mocks.save.mockResolvedValueOnce(mocks.source.file);
    await message(save);
    expect(mocks.save).toHaveBeenLastCalledWith("draft", mocks.source.file, false);
    expect(JSON.parse(post.mock.calls[1][0])).toMatchObject({ modified: false, message: "fileManager.saveSuccess" });
  });
  it("does not relay metadata for another object at the original path", async () => {
    await mount();
    const post = vi.spyOn(frame(), "postMessage").mockImplementation(() => {});
    mocks.info.mockResolvedValueOnce({ ...mocks.source.file, id: "B", name: "private" });
    await message({ event: "remoteInvoke", funtionName: "getFileInfo", msgMarkers: 1 });
    expect(JSON.parse(post.mock.calls[0][0])).toEqual({
      action: "remoteInvokeResponse",
      msgMarkers: 1,
      error: { errResp: "fileIdentity.changed" },
    });
  });
  it("keeps historical versions read-only for both save protocols", async () => {
    mocks.source.version = "previous";
    await mount();
    const post = vi.spyOn(frame(), "postMessage").mockImplementation(() => {});
    await message({ event: "save", xml: "draft" });
    await message({ event: "remoteInvoke", funtionName: "saveFile", functionArgs: [0, 1, "draft"] });
    expect(mocks.save).not.toHaveBeenCalled();
    expect(JSON.parse(post.mock.calls[0][0]).error).toBeTruthy();
  });
  it("ignores an old document load after closing and reopening", async () => {
    await mount();
    const post = vi.spyOn(frame(), "postMessage").mockImplementation(() => {});
    let finish!: (value: ArrayBuffer) => void;
    mocks.read.mockReturnValueOnce(
      new Promise((resolve) => {
        finish = resolve;
      }),
    );
    await message({ event: "init" });
    expect(mocks.read).toHaveBeenCalledWith(mocks.source.file, "v1");
    mocks.source = { ...mocks.source, editSession: { id: 2 } };
    await mount();
    const next = vi.spyOn(frame(), "postMessage").mockImplementation(() => {});
    await act(async () => finish(new ArrayBuffer(4)));
    expect(next).not.toHaveBeenCalled();
    expect(post).not.toHaveBeenCalled();
  });
});
it("takes Photopea bytes only from its own frame and resets buffers when retrying a cancelled save", async () => {
  const source = "https://www.photopea.com";
  mocks.imageUrl.mockResolvedValueOnce({ urls: [{ url: "https://cdn.invalid/file" }] });
  const render = () => act(async () => root.render(<Photopea />));
  const send = (data: unknown, from = frame()) =>
    act(async () => {
      window.dispatchEvent(new MessageEvent("message", { source: from, origin: source, data }));
    });
  const pixels = (n: number) => new Uint8Array([n]).buffer;
  mocks.source.file.name = "image.png";
  await render();
  const post = vi.spyOn(frame(), "postMessage").mockImplementation(() => {});
  await send("done");
  await send("done");
  await send("done");
  expect(post).toHaveBeenCalledTimes(2);
  for (const [, origin] of post.mock.calls) expect(origin).toBe(source);
  await send("SAVE", window);
  await send(pixels(1));
  await send("done");
  expect(mocks.saveImage).not.toHaveBeenCalled();
  await send("SAVE");
  await send(pixels(2));
  await send("done");
  expect(mocks.saveImage).toHaveBeenCalledExactlyOnceWith(pixels(2), mocks.source.file, undefined, false);
  await send("done");
  expect(mocks.saveImage).toHaveBeenCalledOnce();
  mocks.source = { ...mocks.source, version: "v2", file: { ...mocks.source.file, primary_entity: "v2" } };
  await render();
  expect(mocks.imageUrl).toHaveBeenCalledOnce();
  await send("SAVEPSD");
  await send(pixels(3));
  await send("done");
  expect(mocks.saveImage).toHaveBeenLastCalledWith(pixels(3), mocks.source.file, "v2", true);
});
