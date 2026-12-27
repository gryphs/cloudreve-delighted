import { useCallback, useEffect, useRef, useState } from "react";
import type { PaginationResults } from "../../../api/explorer";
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
) {
  const [request, setRequest] = useState<Request>({ query: initialQuery });
  const [rows, setRows] = useState<T[]>([]);
  const [next, setNext] = useState<string>();
  const [status, setStatus] = useState<WorkspacePaging["status"]>("loading");
  const active = useRef<AbortController>();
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
