import { createRoot, Root } from "react-dom/client";
import { act } from "react-dom/test-utils";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import EmptyFileList from "../Explorer/EmptyFileList";
import PaginationFooter from "./PaginationFooter";
import { useAutoPagination } from "./PagePrompt";

const mocks = vi.hoisted(() => ({ load: vi.fn(), dispatch: (value: unknown) => value }));
const manager = {
  current_fs: "trash",
  search_params: { name: ["budget"] },
  list: { files: [] as string[], props: {}, pagination: { next_token: "more" } },
  pagePrompt: undefined as string | undefined,
};
const state = { fileManager: [manager] };
vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock("../../../redux/hooks", () => ({
  useAppDispatch: () => mocks.dispatch,
  useAppSelector: (select: (s: typeof state) => unknown) => select(state),
}));
vi.mock("../../../redux/thunks/filemanager", () => ({ navigateReconcile: mocks.load }));
vi.mock("../../../redux/thunks/file", () => ({}));
vi.mock("../../../session", () => ({ default: {} }));
vi.mock("../../Frame/RadiusFrame.tsx", () => ({ RadiusFrame: "div" }));
vi.mock("../../Frame/NavBar/SearchBar.tsx", () => ({}));
vi.mock("../../Common/Nothing", () => ({ default: () => <div>No results</div> }));
vi.mock("../TopBar/ViewOptionPopover.tsx", () => ({ MinPageSize: 50 }));
vi.mock("../TopBar/TopActions", () => ({}));
vi.mock("../ContextMenu/ContextMenu", () => ({}));
vi.mock("../FileManager", () => ({ FileManagerIndex: { main: 0 } }));
vi.mock("./PaginationItem", () => ({ default: () => null }));

let root: Root;
let host: HTMLDivElement;
function Listing() {
  const page = useAutoPagination(0);
  return (
    <>
      {page?.next_token && <div>Automatic loading</div>}
      {manager.list.files.length ? <div>Existing file</div> : <EmptyFileList key={manager.pagePrompt} />}
      <PaginationFooter />
    </>
  );
}
const render = (prompt?: string, hasFiles = false) =>
  act(async () => {
    manager.pagePrompt = prompt;
    manager.list.files = hasFiles ? ["file"] : [];
    root.render(<Listing />);
  });
beforeEach(() => {
  mocks.load.mockClear();
  host = document.createElement("div");
  root = createRoot(host);
});
afterEach(() => act(async () => root.unmount()));

describe("manual cursor continuation", () => {
  it.each([false, true])("offers a single button without auto loading, previous files = %s", async (hasFiles) => {
    await render("more", hasFiles);
    expect(host.querySelectorAll("button")).toHaveLength(1);
    expect(host.textContent).toContain("navbar.loadMore");
    expect(host.textContent).not.toContain("No results");
    expect(host.textContent).not.toContain("Automatic loading");
    if (hasFiles) expect(host.textContent).toContain("Existing file");
    expect(mocks.load).not.toHaveBeenCalled();
    await act(async () => host.querySelector("button")!.click());
    expect(mocks.load).toHaveBeenCalledExactlyOnceWith(0, { next_page: true, manual: true });
    await render("loading", hasFiles);
    expect(host.querySelector("button")?.disabled).toBe(true);
    await render("retry", hasFiles);
    expect(host.textContent).toContain("uploader.retry");
    await render(undefined, true);
    expect(host.textContent).toContain("Automatic loading");
    expect(host.textContent).not.toContain("navbar.loadMore");
  });
});
