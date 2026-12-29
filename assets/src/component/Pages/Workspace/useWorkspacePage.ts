import { useCallback, useEffect, useRef, useState } from "react";
import type { PaginationResults } from "../../../api/explorer";
import { affects, useFileChanges } from "../../../hooks/useFileChanges";
import type { FileChange } from "../../../session/fileEvents";
import SessionManager from "../../../session";

type Request = { query: string; token?: string; debounce?: boolean };
type LoadPage<T> = (
  query: string,
  token: string | undefined,
  signal: AbortSignal,
) => Promise<{
  rows: T[];
  pagination: PaginationResults;
}>;

export interface WorkspacePaging {
  status: "loading" | "ready" | "failed";
  next?: string;
  query: string;
  search: (value: string) => void;
  refresh: () => void;
  retry: () => void;
  loadMore: () => void;
}

// Each tab and account mounts a separate list. Keep names and selection out of
// the URL, local storage and the file manager's directory cache.
export function useWorkspacePage<T extends { id: string }>(
  accountId: string,
  fetchPage: LoadPage<T>,
  beforeLoad?: (append: boolean) => boolean,
  initialQuery = "",
  kinds: FileChange["kind"][] = ["received"],
  busy = false,
) {
  const [request, setRequest] = useState<Request>({ query: initialQuery });
  const [rows, setRows] = useState<T[]>([]);
  const [next, setNext] = useState<string>();
  const [status, setStatus] = useState<WorkspacePaging["status"]>("loading");
  const active = useRef<AbortController>();
  const pages = useRef(1);
  const [revision, setRevision] = useState(0);
  const applied = useRef(0);
  const sameAccount = useCallback(() => SessionManager.currentLoginOrNull()?.user.id === accountId, [accountId]);

  useEffect(() => {
    const controller = new AbortController();
    active.current = controller;
    const { signal } = controller;
    const { query, token } = request;
    const timer = window.setTimeout(
      async () => {
        if (signal.aborted || !sameAccount()) return;
        try {
          const page = await fetchPage(query.trim(), token, signal);
          if (signal.aborted || !sameAccount()) return;
          if (!page?.pagination || !Array.isArray(page.rows)) throw new Error();
          setRows((previous) => {
            const byId = new Map((token ? previous : []).map((row) => [row.id, row]));
            page.rows.forEach((row) => byId.set(row.id, row));
            return Array.from(byId.values());
          });
          pages.current = token ? pages.current + 1 : 1;
          // A whole page may be inaccessible and still have a continuation.
          setNext(page.pagination.next_token);
          setStatus("ready");
        } catch {
          if (!signal.aborted && sameAccount()) setStatus("failed");
        }
      },
      request.debounce && query.trim() ? 250 : 0,
    );
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [fetchPage, request, sameAccount]);

  useFileChanges((changes) => {
    if (affects(changes, undefined, ...kinds)) setRevision((value) => value + 1);
  });

  // Preserve the query, visible range and selection. A write during a user
  // action or a foreground page load is picked up as soon as it finishes.
  useEffect(() => {
    if (busy || status === "loading" || revision === applied.current || !sameAccount()) return;
    const controller = new AbortController();
    const { signal } = controller;
    const refresh = async () => {
      const byId = new Map<string, T>();
      let token: string | undefined;
      let count = 0;
      do {
        const page = await fetchPage(request.query.trim(), token, signal);
        if (signal.aborted || !sameAccount() || !page?.pagination || !Array.isArray(page.rows)) return;
        page.rows.forEach((row) => byId.set(row.id, row));
        count++;
        token = page.pagination.next_token;
      } while (token && count < pages.current);
      applied.current = revision;
      pages.current = count;
      setRows(Array.from(byId.values()));
      setNext(token);
      setStatus("ready");
    };
    void refresh().catch(() => {});
    return () => controller.abort();
  }, [busy, fetchPage, request, revision, sameAccount, status]);

  const clearRows = () => {
    setRows([]);
    setNext(undefined);
    setStatus("ready");
  };
  const load = (query: string, token?: string, debounce = false) => {
    if (beforeLoad && !beforeLoad(!!token)) return;
    active.current?.abort();
    if (!token) clearRows();
    setStatus("loading");
    setRequest({ query, token, debounce });
  };
  const paging: WorkspacePaging = {
    status,
    next,
    query: request.query,
    search: (value: string) => load(value, undefined, true),
    refresh: () => load(request.query),
    retry: () => load(request.query, request.token),
    loadMore: () => load(request.query, next),
  };
  return { rows, setRows, clearRows, sameAccount, paging };
}
