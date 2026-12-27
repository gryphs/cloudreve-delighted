import dayjs from "dayjs";
import { describe, expect, it, vi } from "vitest";
import { FileType } from "../api/explorer";
import {
  allowedSearchBase,
  ConditionType,
  currentPeriod,
  editKeywords,
  modifiedPeriod,
  readSearch,
  searchConditions,
  searchParams,
  searchPath,
  searchScopes,
  splitKeywords,
  validRanges,
} from "./search";
import CrUri from "./uri";

vi.mock("../session", () => ({ default: {} }));

describe("file search URI", () => {
  it("replaces every old key, including adjacent fields, repeated names and metadata", () => {
    const uri = new CrUri("cloudreve://my/d?type=file&name=a&category=image&name=b&meta_title=z&size_gte=4");
    expect(uri.pure_uri("category").toString()).toBe("cloudreve://my/d?category=image");
    expect(uri.setSearchParam({ type: FileType.folder }).toString()).toBe("cloudreve://my/d?type=folder");
    expect(uri.setSearchParam({ case_folding: true, name_op_or: true, size_gte: 0 }).toString()).toBe(
      "cloudreve://my/d",
    );
  });

  it("round-trips an older OR link with a preset, literal terms, tags and both metadata modes", () => {
    const { base, params } = readSearch(
      "cloudreve://mine:pw@share/sub?name=tax%20year&name=%22*%22&use_or=false&case_folding=0&category=document" +
        "&type=file&meta_tag%3Afinance=&meta_label=one&exact_meta_label=two&updated_lte=7&created_gte=0&size_lte=9",
    );
    expect(base).toBe("cloudreve://mine:pw@share/sub");
    expect(params.name).toEqual(["tax year", '"*"']);
    expect(params.name_op_or).toBe(true);
    expect(params.case_folding).toBe(true);
    expect(params.type).toBe(FileType.file);
    const conditions = searchConditions(params);
    expect(conditions.filter((c) => c.type === ConditionType.metadata)).toHaveLength(2);
    expect(conditions.find((c) => c.type === ConditionType.tag)?.tags).toEqual(["finance"]);
    const canonical = searchPath({ base, params: searchParams(conditions) });
    expect(readSearch(canonical)).toEqual({ base, params });
    const removed = conditions.filter((c) => c.type !== ConditionType.category && !c.metadata_strong_match);
    const reduced = readSearch(searchPath({ base, params: searchParams(removed) }));
    expect(reduced.params.category).toBeUndefined();
    expect(reduced.params.metadata_strong_match).toBeUndefined();
    expect(reduced.params.metadata).toEqual(params.metadata);
    expect(reduced.params.name_op_or).toBe(true);
  });

  it("preserves literal symbols and grouped words without changing an untouched advanced term", () => {
    const words = splitKeywords('  Q1\t  "budget *"   *%_ + 标记  ');
    expect(words).toEqual(["Q1", '"budget *"', "*%_", "+", "标记"]);
    const params = editKeywords({ category: "document" }, words.join(" "));
    expect(readSearch(searchPath({ base: "cloudreve://my", params })).params.name).toEqual(words);
    expect(editKeywords(params, "   ")).toEqual({ category: "document" });
    const original = { name: ["one term", "B"], name_op_or: true };
    expect(editKeywords(original, "one term B")).toEqual(original);
    expect(editKeywords(original, "A B")).toEqual({ ...original, name: ["A", "B"] });
  });

  it("searches original trash names and reopens double-encoded legacy links without rewriting exact metadata", () => {
    const base = "cloudreve://trash";
    const original = "Q1 预算_%*.pdf";
    const legacy = new CrUri(base)
      .addQuery("meta_sys:restore_uri", encodeURI(original))
      .addQuery("exact_meta_sys:restore_uri", "protected")
      .toString();
    const draft = readSearch(legacy);
    expect(draft.params).toEqual({ name: [original], metadata_strong_match: { "sys:restore_uri": "protected" } });
    const updated = new CrUri(searchPath(draft));
    expect(updated.query("name")).toEqual([original]);
    expect(updated.query("meta_sys:restore_uri")).toEqual([]);
    expect(readSearch(base + "/?meta_sys:restore_uri=100%25").params.name).toEqual(["100%"]);
  });

  it("handles single bounds, epoch times, unbounded sizes and duplicate scalar keys", () => {
    const { params } = readSearch(
      "cloudreve://my?size_gte=0&size_lte=42&size_lte=20&created_gte=0&updated_lte=23&category=image&category=video",
    );
    expect(params).toEqual({ category: "image", size_lte: 42, created_at_gte: 0, updated_at_lte: 23 });
    expect(validRanges(params)).toBe(true);
    expect(validRanges({ ...params, updated_at_gte: 24 })).toBe(false);
    expect(validRanges({ ...params, size_gte: 80 })).toBe(false);
    expect(validRanges({ size_lte: -1 })).toBe(false);
    expect(validRanges({ created_at_gte: NaN })).toBe(false);
    expect(searchPath({ base: "cloudreve://my", params: { size_lte: 0, size_gte: 3 } })).toBe(
      "cloudreve://my/?size_gte=3",
    );
  });

  it("uses whole local calendar days through 23:59:59, including DST changes", () => {
    const now = dayjs("2026-03-10T12:15:00");
    const range = modifiedPeriod(7, now);
    expect(dayjs.unix(range.updated_at_gte!).format("YYYY-MM-DD HH:mm:ss")).toBe("2026-03-04 00:00:00");
    expect(dayjs.unix(range.updated_at_lte!).format("YYYY-MM-DD HH:mm:ss")).toBe("2026-03-10 23:59:59");
    expect(currentPeriod(range, now)).toBe(7);
    expect(currentPeriod(range, now.add(1, "d"))).toBe("custom");
    expect(currentPeriod({ updated_at_lte: 15 }, now)).toBe("custom");
    expect(currentPeriod({}, now)).toBe("");
  });

  it("keeps a guest inside the same share and does not inherit old filters in a new location", () => {
    const path = "cloudreve://abc:secret@share/budget/2026?category=image&type=file";
    expect(searchScopes(path)).toEqual([
      { base: "cloudreve://abc:secret@share/budget/2026", label: "searchFilters.currentFolder", folder: "2026" },
      { base: "cloudreve://abc:secret@share", label: "searchFilters.currentShare" },
    ]);
    expect(searchScopes(path, undefined, true)).toEqual([
      { base: "cloudreve://abc:secret@share", label: "searchFilters.currentShare" },
    ]);
    expect(allowedSearchBase(path, "cloudreve://abc:secret@share/2025")).toBe(true);
    expect(allowedSearchBase(path, "cloudreve://abc@share")).toBe(false);
    expect(allowedSearchBase(path, "cloudreve://other:secret@share")).toBe(false);
    expect(allowedSearchBase(path, "cloudreve://my")).toBe(false);
    expect(allowedSearchBase(path, "cloudreve://my", "alice")).toBe(true);
    const loggedIn = searchScopes(path, "alice");
    expect(loggedIn.map((scope) => scope.base)).toContain("cloudreve://my");
    expect(loggedIn.map((scope) => scope.base)).toContain("cloudreve://trash");
    expect(
      searchScopes("cloudreve://my/?category=audio", "alice").filter((scope) => scope.label === "navbar.myFiles"),
    ).toHaveLength(1);
  });
});
