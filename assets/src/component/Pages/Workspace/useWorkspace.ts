import { enqueueSnackbar } from "notistack";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { clearWorkspaceRecent, updateWorkspace, WorkspaceView } from "../../../api/workspace.ts";
import { useAppDispatch } from "../../../redux/hooks.ts";
import { confirmOperation } from "../../../redux/thunks/dialog.ts";
import { setStarred } from "../../../redux/thunks/workspace.ts";
import { maxWorkspaceSelection, toggleStarValue } from "../../../util/workspace.ts";
import { useOwnedPage } from "./useOwnedPage";

export function useWorkspace(view: WorkspaceView, accountId: string) {
  const { t } = useTranslation();
  const dispatch = useAppDispatch();
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const { files, setFiles, clearRows, sameAccount, paging, busy, unavailable, navigate, run } = useOwnedPage(
    view,
    accountId,
    "",
    () => setSelected(new Set()),
  );
  const chosen = files.filter((f) => selected.has(f.id));
  useEffect(() => {
    if (chosen.length !== selected.size) setSelected(new Set(chosen.map((file) => file.id)));
  }, [files]);
  const allSelected = selected.size > 0 && selected.size === Math.min(files.length, maxWorkspaceSelection);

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

  const open = (id: string, locate: boolean) =>
    navigate(id, locate ? "locate" : view === "reviews" ? "discussion" : "open");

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
