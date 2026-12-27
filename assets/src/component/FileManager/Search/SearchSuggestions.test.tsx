import { createRoot, Root } from "react-dom/client";
import { act } from "react-dom/test-utils";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { FullTextSearchResults } from "../../../api/explorer";
import { readSearch } from "../../../util/search";
import SearchSuggestions from "./SearchSuggestions";

const mocks = vi.hoisted(() => ({
  request: vi.fn(),
  accountId: "alice",
  dispatch: (value: unknown) => value,
}));
const file = (id: string, fs = "my") => ({
  name: "Budget " + id,
  id,
  type: 0,
  size: 3,
  created_at: "",
  updated_at: "",
  owned: true,
  path: "cloudreve://" + fs + "/" + id,
});
const page = (id: string, total = 1): FullTextSearchResults => ({
  hits: [{ file: file(id), content: id }],
  total,
});
const state = {
  siteConfig: { explorer: { config: { full_text_search: true } } },
  fileManager: [
    {
      tree: {
        one: { file: file("one") },
        trash: { file: file("hidden", "trash") },
        other: { file: file("private", "share") },
      },
    },
  ],
};
vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (s: string) => s }) }));
vi.mock("../../../api/api", () => ({ sendFullTextSearch: mocks.request }));
vi.mock("../../../redux/hooks", () => ({
  useAppDispatch: () => mocks.dispatch,
  useAppSelector: (select: (s: typeof state) => unknown) => select(state),
}));
vi.mock("../../../session", () => ({ default: { currentLoginOrNull: () => ({ user: { id: mocks.accountId } }) } }));
vi.mock("../FileManager", () => ({ FileManagerIndex: { main: 0 } }));
vi.mock("./FullTextSearchResult", () => ({
  default: ({
    results,
    hasMore,
    onLoadMore,
  }: {
    results: FullTextSearchResults["hits"];
    hasMore: boolean;
    onLoadMore: () => void;
  }) => (
    <div>
      {results?.map(({ content }) => content).join(" ")}
      {hasMore && <button onClick={onLoadMore}>More</button>}
    </div>
  ),
}));
vi.mock("./FuzzySearchResult", () => ({
  default: ({ files }: { files: { name: string }[] }) => <div>{files.map(({ name }) => name).join(" ")}</div>,
}));

let root: Root;
let host: HTMLDivElement;
const base = "cloudreve://my/?case_folding&name=";
const render = (path: string) =>
  act(async () => {
    root.render(<SearchSuggestions draft={readSearch(path)} accountId={mocks.accountId} />);
  });
const advance = () =>
  act(async () => {
    await vi.advanceTimersByTimeAsync(410);
  });

beforeEach(() => {
  vi.useFakeTimers();
  mocks.accountId = "alice";
  mocks.request.mockReset();
  host = document.createElement("div");
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  vi.useRealTimers();
});

describe("file search suggestions", () => {
  it("only searches recent personal paths and never mixes suggestions with scoped or advanced criteria", async () => {
    mocks.request.mockResolvedValue(page("current"));
    await render(base + "Budget");
    await advance();
    expect(host.textContent).toContain("Budget one");
    expect(host.textContent).not.toContain("hidden");
    expect(host.textContent).not.toContain("private");
    expect(host.textContent).toContain("current");
    for (const uri of [
      base + "Budget&category=image",
      base + "Budget&type=file",
      base + "Budget&use_or",
      base + "Budget&updated_lte=8",
      base + "Budget&exact_meta_label=A",
      base + "*.pdf",
      "cloudreve://my/sub?case_folding&name=Budget",
      "cloudreve://abc:pw@share?case_folding&name=Budget",
      "cloudreve://trash?case_folding&name=Budget",
      "cloudreve://bob@my?case_folding&name=Budget",
      "cloudreve://my?name=Budget",
    ]) {
      await render(uri);
      await advance();
      expect(host.textContent).toBe("");
    }
    expect(mocks.request).toHaveBeenCalledOnce();
  });

  it("cancels the debounce and ignores a late first page after changing the query", async () => {
    let finish!: (value: FullTextSearchResults) => void;
    mocks.request
      .mockReturnValueOnce(new Promise((resolve) => (finish = resolve)))
      .mockResolvedValueOnce(page("correct"));
    await render(base + "partial");
    await render(base + "earlier");
    await advance();
    expect(mocks.request).toHaveBeenCalledExactlyOnceWith("earlier", 0, expect.any(AbortSignal));
    await render(base + "current");
    expect(mocks.request.mock.calls[0][2].aborted).toBe(true);
    await advance();
    await act(async () => finish(page("obsolete")));
    expect(host.textContent).toContain("correct");
    expect(host.textContent).not.toContain("obsolete");
  });

  it("drops pending pagination on clear and never displays a response for another account", async () => {
    let finish!: (value: FullTextSearchResults) => void;
    mocks.request
      .mockResolvedValueOnce(page("first", 30))
      .mockReturnValueOnce(new Promise((resolve) => (finish = resolve)));
    await render(base + "sample");
    await advance();
    await act(async () => host.querySelector("button")!.click());
    expect(mocks.request).toHaveBeenLastCalledWith("sample", 1, expect.any(AbortSignal));
    await render("cloudreve://my");
    expect(mocks.request.mock.calls[1][2].aborted).toBe(true);
    await act(async () => finish(page("old page")));
    expect(host.textContent).toBe("");
    mocks.request.mockImplementationOnce(async () => {
      mocks.accountId = "bob";
      return page("other account");
    });
    await render(base + "next");
    await advance();
    expect(host.textContent).not.toContain("other account");
  });
});
