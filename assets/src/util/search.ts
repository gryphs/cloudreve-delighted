import dayjs, { Dayjs } from "dayjs";
import { Metadata } from "../api/explorer";
import CrUri, { Filesystem, SearchParam } from "./uri";

export interface SearchDraft {
  base: string;
  params: SearchParam;
}

export enum ConditionType {
  name,
  size,
  created,
  modified,
  type,
  metadata,
  base,
  tag,
  category,
}

export interface Condition {
  type: ConditionType;
  category?: string;
  case_folding?: boolean;
  names?: string[];
  name_op_or?: boolean;
  file_type?: number;
  size_gte?: number;
  size_lte?: number;
  metadata_key?: string;
  metadata_value?: string;
  metadata_strong_match?: boolean;
  base_uri?: string;
  tags?: string[];
  id?: string;
  metadata_key_readonly?: boolean;
  created_gte?: number;
  created_lte?: number;
  updated_gte?: number;
  updated_lte?: number;
}

export function readSearch(path: string): SearchDraft {
  const uri = new CrUri(path);
  return { base: uri.pure_uri().toString(), params: uri.searchParams() ?? {} };
}

export function searchPath({ base, params }: SearchDraft) {
  return new CrUri(base).setSearchParam(params).toString();
}

// Quotation marks are part of the server's literal-match syntax. In
// particular, "*" and * have distinct meanings.
export function splitKeywords(input: string): string[] {
  const parts: string[] = [];
  let quoted = false;
  let word = "";
  for (const char of input.trim()) {
    if (char === '"') quoted = !quoted;
    if (!quoted && /\s/u.test(char)) {
      if (word) parts.push(word);
      word = "";
    } else {
      word += char;
    }
  }
  if (word) parts.push(word);
  return parts;
}

export function editKeywords(params: SearchParam, input: string): SearchParam {
  const { name, name_op_or, case_folding, ...rest } = params;
  if (!input.trim()) return rest;
  // A single advanced-search term may itself contain spaces.
  if (name?.join(" ") === input) return params;
  return { ...rest, name: splitKeywords(input), name_op_or, case_folding: name?.length ? case_folding : true };
}

export const periods = [1, 7, 30, 365] as const;

export function modifiedPeriod(days: number, now: Dayjs = dayjs()): SearchParam {
  return {
    updated_at_gte: now
      .subtract(days - 1, "day")
      .startOf("day")
      .unix(),
    updated_at_lte: now.endOf("day").unix(),
  };
}

export function currentPeriod(params: SearchParam, now: Dayjs = dayjs()) {
  const { updated_at_gte, updated_at_lte } = params;
  if (updated_at_gte === undefined && updated_at_lte === undefined) return "";
  return (
    periods.find((days) => {
      const range = modifiedPeriod(days, now);
      return range.updated_at_gte === updated_at_gte && range.updated_at_lte === updated_at_lte;
    }) ?? "custom"
  );
}

export const categoryLabels = {
  document: "navbar.documents",
  image: "navbar.photos",
  video: "navbar.videos",
  audio: "navbar.music",
} as const;

// Scope values are internal. Use only a label and an opaque option index in
// the rendered select: a share URI may contain its password.
export function searchScopes(path: string, accountId?: string, singleFile = false) {
  const current = new CrUri(path).pure_uri();
  const options: { base: string; label: string; folder?: string }[] = [];
  function add(base: string, label: string, folder?: string) {
    if (!options.some((entry) => entry.base === base)) options.push({ base, label, folder });
  }
  if (!singleFile && !current.is_root()) {
    add(current.toString(), "searchFilters.currentFolder", current.elements().slice(-1)[0]);
  }
  if (!singleFile || current.fs() === Filesystem.share) {
    switch (current.fs()) {
      case Filesystem.share:
        add(current.base(), "searchFilters.currentShare");
        break;
      case Filesystem.my:
        add(current.base(), current.id() && current.id() !== accountId ? "navbar.hisFiles" : "navbar.myFiles");
        break;
      case Filesystem.trash:
        add(current.base(), "navbar.trash");
        break;
      case Filesystem.shared_with_me:
        add(current.base(), "navbar.sharedWithMe");
        break;
      case Filesystem.shared_by_me:
        add(current.base(), "navbar.myShare");
        break;
    }
  }
  if (accountId) {
    if (current.fs() !== Filesystem.my || (current.id() && current.id() !== accountId)) {
      add("cloudreve://my", "navbar.myFiles");
    }
    add("cloudreve://trash", "navbar.trash");
    add("cloudreve://shared_with_me", "navbar.sharedWithMe");
  }
  return options;
}

export function allowedSearchBase(path: string, base: string, accountId?: string) {
  if (!base) return false;
  const source = new CrUri(path);
  const target = new CrUri(base);
  if (target.fs() === Filesystem.share) return source.base() === target.base();
  if (!accountId) return false;
  if (source.base() === target.base()) return true;
  if (target.id() && target.id() !== accountId) return false;
  return [Filesystem.my, Filesystem.trash, Filesystem.shared_with_me].includes(target.fs());
}

// Neither the full-text index nor the local tree implements all of the filters.
export function canSuggest({ base, params }: SearchDraft, accountId?: string) {
  if (!base || !accountId || !params.case_folding || params.name_op_or || !params.name?.length) return false;
  const uri = new CrUri(base);
  if (uri.fs() !== Filesystem.my || !uri.is_root() || (uri.id() && uri.id() !== accountId)) return false;
  const text = params.name.join(" ");
  return text.trim().length >= 2 && !/["*]/.test(text) && searchConditions(params).length === 1;
}

export function searchConditions(params: SearchParam): Condition[] {
  const list: Condition[] = [];
  if (params.name?.length) {
    list.push({
      type: ConditionType.name,
      names: params.name,
      name_op_or: !!params.name_op_or,
      case_folding: !!params.case_folding,
    });
  }
  if (params.category) list.push({ type: ConditionType.category, category: params.category });
  if (params.type !== undefined) list.push({ type: ConditionType.type, file_type: params.type });
  if (params.size_gte || params.size_lte) {
    list.push({ type: ConditionType.size, size_gte: params.size_gte, size_lte: params.size_lte });
  }
  if (params.created_at_gte !== undefined || params.created_at_lte !== undefined) {
    list.push({ type: ConditionType.created, created_gte: params.created_at_gte, created_lte: params.created_at_lte });
  }
  if (params.updated_at_gte !== undefined || params.updated_at_lte !== undefined) {
    list.push({ type: ConditionType.modified, updated_gte: params.updated_at_gte, updated_lte: params.updated_at_lte });
  }
  const tags: string[] = [];
  function addMetadata(values: SearchParam["metadata"], exact: boolean) {
    for (const [key, value] of Object.entries(values ?? {})) {
      if (!exact && key.startsWith(Metadata.tag_prefix) && !value) {
        tags.push(key.slice(Metadata.tag_prefix.length));
      } else {
        list.push({
          type: ConditionType.metadata,
          metadata_key: key,
          metadata_value: value,
          metadata_strong_match: exact,
          id: exact ? "exact:" + key : key,
        });
      }
    }
  }
  addMetadata(params.metadata, false);
  addMetadata(params.metadata_strong_match, true);
  if (tags.length) list.push({ type: ConditionType.tag, tags });
  return list;
}

export function searchParams(conditions: Condition[]): SearchParam {
  const params: SearchParam = {};
  const fuzzy: [string, string][] = [];
  const exact: [string, string][] = [];
  for (const c of conditions) {
    switch (c.type) {
      case ConditionType.name: {
        const names = c.names?.filter((s) => s.trim());
        if (names?.length) {
          params.name = names;
          params.name_op_or = c.name_op_or;
          params.case_folding = c.case_folding;
        }
        break;
      }
      case ConditionType.category:
        params.category = c.category;
        break;
      case ConditionType.type:
        params.type = c.file_type;
        break;
      case ConditionType.tag:
        c.tags?.forEach((tag) => fuzzy.push([Metadata.tag_prefix + tag, ""]));
        break;
      case ConditionType.metadata:
        if (c.metadata_key) (c.metadata_strong_match ? exact : fuzzy).push([c.metadata_key, c.metadata_value ?? ""]);
        break;
      case ConditionType.size:
        if (c.size_gte) params.size_gte = c.size_gte;
        if (c.size_lte) params.size_lte = c.size_lte;
        break;
      case ConditionType.created:
        params.created_at_gte = c.created_gte;
        params.created_at_lte = c.created_lte;
        break;
      case ConditionType.modified:
        params.updated_at_gte = c.updated_gte;
        params.updated_at_lte = c.updated_lte;
        break;
    }
  }
  if (fuzzy.length) params.metadata = Object.fromEntries(fuzzy);
  if (exact.length) params.metadata_strong_match = Object.fromEntries(exact);
  return params;
}

export function validRanges(params: SearchParam) {
  if ((params.size_gte ?? 0) < 0 || (params.size_lte ?? 0) < 0) return false;
  return [
    [params.created_at_gte, params.created_at_lte],
    [params.updated_at_gte, params.updated_at_lte],
    [params.size_gte, params.size_lte],
  ].every(([lower, upper]) => {
    if ([lower, upper].some((value) => value !== undefined && !Number.isSafeInteger(value))) return false;
    return lower === undefined || upper === undefined || lower <= upper;
  });
}
