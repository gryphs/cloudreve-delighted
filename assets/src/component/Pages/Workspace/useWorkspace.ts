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
import { isWorkspaceFile, maxWorkspaceSelection, toggleStarValue } from "../../../util/workspace.ts";
import { useWorkspacePage } from "./useWorkspacePage";

export function useWorkspace(view: WorkspaceView, accountId: string) {
  const { t } = useTranslation();
  const dispatch = useAppDispatch();
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const [unavailable, setUnavailable] = useState(false);
  const action = useRef<AbortController>();
  const fetchPage = useCallback(
    async (query: string, token: string | undefined, signal: AbortSignal) => {
      const { files, pagination } = await dispatch(getWorkspace(view, query, token, signal));
      const rows = files.filter(
        (file) => isWorkspaceFile(file, accountId) && (view !== "reviews" || (file.open_threads ?? 0) > 0),
      );
      return { rows, pagination };
    },
    [accountId, dispatch, view],
  );
  const {
    rows: files,
    setRows: setFiles,
    clearRows,
    sameAccount,
    paging,
  } = useWorkspacePage<FileResponse>(accountId, fetchPage, (append) => {
    if (action.current) return false;
    if (!append) setSelected(new Set());
    setUnavailable(false);
    return true;
  });
  const chosen = files.filter((f) => selected.has(f.id));
  const allSelected = selected.size > 0 && selected.size === Math.min(files.length, maxWorkspaceSelection);

  useEffect(() => () => action.current?.abort(), []);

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
    if (action.current || !sameAccount() || paging.status === "loading") return;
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
        dispatch(navigateFromWorkspace(fresh, locate ? "locate" : view === "reviews" ? "discussion" : "open"));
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
        clearRows();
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
    paging,
    busy,
    unavailable,
    selected,
    chosen,
    allSelected,
    toggle,
    toggleAll,
    open,
    change,
  };
}
