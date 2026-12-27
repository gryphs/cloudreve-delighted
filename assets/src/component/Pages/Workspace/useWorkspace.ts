import { enqueueSnackbar } from "notistack";
import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type { FileResponse } from "../../../api/explorer.ts";
import {
  clearWorkspaceRecent,
  getWorkspace,
  getWorkspaceItem,
  updateWorkspace,
  WorkspaceView,
} from "../../../api/workspace.ts";
import { useAppDispatch } from "../../../redux/hooks.ts";
import { confirmOperation } from "../../../redux/thunks/dialog.ts";
import { navigateFromWorkspace } from "../../../redux/thunks/filemanager.ts";
import { setStarred } from "../../../redux/thunks/workspace.ts";
import SessionManager from "../../../session";
import { isWorkspaceFile, maxWorkspaceSelection, toggleStarValue } from "../../../util/workspace.ts";

type Request = { query: string; token?: string; debounce?: boolean };

// Each tab and account mounts a separate list. Keep names and selection out of
// the URL, local storage and the file manager's directory cache.
export function useWorkspace(view: WorkspaceView, accountId: string) {
  const { t } = useTranslation();
  const dispatch = useAppDispatch();
  const [request, setRequest] = useState<Request>({ query: "" });
  const [files, setFiles] = useState<FileResponse[]>([]);
  const [next, setNext] = useState<string>();
  const [status, setStatus] = useState<"loading" | "ready" | "failed">("loading");
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const [unavailable, setUnavailable] = useState(false);
  const action = useRef<AbortController>();
  const sameAccount = useCallback(() => SessionManager.currentLoginOrNull()?.user.id === accountId, [accountId]);
  const chosen = files.filter((f) => selected.has(f.id));
  const allSelected = selected.size > 0 && selected.size === Math.min(files.length, maxWorkspaceSelection);

  useEffect(() => () => action.current?.abort(), []);

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    const { query, token } = request;
    const timer = window.setTimeout(
      async () => {
        if (!sameAccount()) return;
        try {
          const page = await dispatch(getWorkspace(view, query.trim(), token, signal));
          if (signal.aborted || !sameAccount()) return;
          if (!page?.pagination || !Array.isArray(page.files)) throw new Error();
          const valid = page.files.filter((file) => isWorkspaceFile(file, accountId));
          setFiles((previous) => {
            if (!token) return valid;
            const byId = new Map(previous.map((file) => [file.id, file]));
            valid.forEach((file) => byId.set(file.id, file));
            return Array.from(byId.values());
          });
          // A page may contain only deleted items and still have a continuation.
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
  }, [accountId, dispatch, view, request, sameAccount]);

  const load = (query: string, token?: string, debounce = false) => {
    if (action.current) return;
    if (!token) {
      setFiles([]);
      setSelected(new Set());
      setNext(undefined);
    }
    setUnavailable(false);
    setStatus("loading");
    setRequest({ query, token, debounce });
  };

  const toggle = (id: string) => {
    setSelected((previous) => {
      const updated = new Set(previous);
      if (updated.has(id)) updated.delete(id);
      else if (updated.size < maxWorkspaceSelection) updated.add(id);
      return updated;
    });
  };

  const toggleAll = () => {
    const ids = new Set(selected);
    for (const file of files) {
      if (ids.size >= maxWorkspaceSelection) break;
      ids.add(file.id);
    }
    setSelected(allSelected ? new Set() : ids);
  };

  const run = async (operation: (signal: AbortSignal) => Promise<void>) => {
    if (action.current || !sameAccount() || status === "loading") return;
    const controller = new AbortController();
    action.current = controller;
    setBusy(true);
    setUnavailable(false);
    try {
      await operation(controller.signal);
    } finally {
      action.current = undefined;
      if (!controller.signal.aborted) setBusy(false);
    }
  };

  const open = (id: string, locate: boolean) =>
    run(async (signal) => {
      try {
        const fresh = await dispatch(getWorkspaceItem(id, signal));
        if (signal.aborted || !sameAccount()) return;
        if (fresh?.id !== id || !isWorkspaceFile(fresh, accountId)) throw new Error();
        dispatch(navigateFromWorkspace(fresh, locate));
      } catch {
        if (!signal.aborted && sameAccount()) setUnavailable(true);
      }
    });

  const change = (type: "star" | "remove" | "clear", targets = chosen) =>
    run(async (signal) => {
      const ids = new Set(targets.map((file) => file.id));
      const starred = toggleStarValue(targets);
      const active = () => !signal.aborted && sameAccount();
      try {
        if (type === "clear") {
          await dispatch(confirmOperation(t("workspace.confirmClear")));
          if (!active()) return;
          await dispatch(clearWorkspaceRecent());
        } else if (type === "remove") {
          await dispatch(updateWorkspace([...ids], { opened: false }));
        } else if (!(await dispatch(setStarred(targets, starred)))) {
          return;
        }
      } catch {
        // The confirmation may have been cancelled. Failed writes are reported
        // by the request handler and leave the current rows and selection intact.
        return;
      }
      if (!active()) return;
      if (type === "clear") {
        setFiles([]);
        setNext(undefined);
        setStatus("ready");
        enqueueSnackbar(t("workspace.cleared"), { variant: "success" });
      } else if (type === "remove" || (view === "starred" && !starred)) {
        setFiles((rows) => rows.filter((file) => !ids.has(file.id)));
        enqueueSnackbar(t(type === "remove" ? "workspace.removedRecent" : "workspace.removed"), { variant: "success" });
      } else {
        setFiles((rows) => rows.map((file) => (ids.has(file.id) ? { ...file, starred } : file)));
        enqueueSnackbar(t(starred ? "workspace.added" : "workspace.removed"), { variant: "success" });
      }
      setSelected(new Set());
    });

  return {
    files,
    status,
    busy,
    unavailable,
    next,
    query: request.query,
    search: (value: string) => load(value, undefined, true),
    refresh: () => load(request.query),
    retry: () => load(request.query, request.token),
    loadMore: () => load(request.query, next),
    selected,
    chosen,
    allSelected,
    toggle,
    toggleAll,
    open,
    change,
  };
}
