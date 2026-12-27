import { sendRestoreFile } from "../../api/api";
import type { RestoreReport } from "../../api/explorer";
import { AppError, Code, Response } from "../../api/request";
import { FileManagerIndex } from "../../component/FileManager/FileManager";
import { defaultPath } from "../../hooks/useNavigation";
import SessionManager from "../../session";
import { RecoveryBatch, remainingReceipts, validRecoveryBatch, validRestoreDestination } from "../../util/recovery";
import { invalidateRecoveryTrees, resetFileManager, setSelected } from "../fileManagerSlice";
import type { AppThunk } from "../store";
import { selectPath } from "./dialog";
import { longRunningTaskWithSnackbar } from "./file";
import { loadChild, navigateReconcile } from "./filemanager";

export type RecoveryResult =
  | { kind: "done" | "remaining" | "unknown"; batch: RecoveryBatch; restored: number; details?: Response<unknown> }
  | { kind: "cancelled" | "expired" };

// A context action and a recent deletion can refer to the same entry.
// Serialize only overlapping requests, keeping independent batches usable.
const pending = new Set<string>();

export function restoreBatch(batch: RecoveryBatch, chooseDestination = false): AppThunk<Promise<RecoveryResult>> {
  return async (dispatch, getState) => {
    const { main, selector } = FileManagerIndex;
    const { accountId, session, entries } = batch;
    const current = () =>
      SessionManager.currentLoginOrNull()?.user.id === accountId &&
      getState().fileManager[main].sessionRevision === session;
    if (!current() || !validRecoveryBatch(batch)) return { kind: "expired" };
    const keys = entries.map(({ path }) => JSON.stringify([accountId, session, path]));
    if (keys.some((key) => pending.has(key))) return { kind: "cancelled" };
    keys.forEach((key) => pending.add(key));
    try {
      let dst: string | undefined;
      if (chooseDestination) {
        if (getState().globalState.pathSelectDialogOpen) return { kind: "cancelled" };
        dispatch(resetFileManager(selector));
        dst = await dispatch(selectPath("restore", defaultPath));
        if (!current()) return { kind: "expired" };
        if (!dst || !validRestoreDestination(dst, accountId)) return { kind: "cancelled" };
      }

      let report: RestoreReport | undefined;
      let details: Response<unknown> | undefined;
      let failed = false;
      try {
        report = await longRunningTaskWithSnackbar(
          dispatch(
            sendRestoreFile({ uris: entries.map((entry) => entry.path), report: true, ...(dst && { dst }) }, accountId),
          ),
          "application:modals.processingRestoring",
        );
      } catch (error) {
        if (error instanceof AppError && error.code === Code.BatchOperationNotFullyCompleted) {
          report = error.response.data;
          details = error.response;
        } else {
          failed = true;
        }
      }
      if (!current()) return { kind: "expired" };

      // Neither a successful HTTP response nor an empty error map can identify
      // the entries a server committed. Only consume its exact URI receipts.
      const remaining = failed ? entries : remainingReceipts(entries, report);
      const restored = remaining ? entries.length - remaining.length : 0;
      const fm = getState().fileManager[main];
      const refreshParent = dst ?? defaultPath;
      dispatch(invalidateRecoveryTrees());
      if (restored) {
        const keep = new Set(remaining?.map((entry) => entry.path));
        const completed = new Set(entries.filter((entry) => !keep.has(entry.path)).map((entry) => entry.path));
        const selected = Object.values(fm.selected).filter((file) => !completed.has(file.path));
        if (selected.length !== Object.keys(fm.selected).length)
          dispatch(setSelected({ index: main, value: selected }));
      }
      if (fm.path) dispatch(navigateReconcile(main));
      if (fm.path !== refreshParent && fm.tree[refreshParent]?.children) dispatch(loadChild(main, refreshParent));

      if (!remaining) return { kind: "unknown", batch: { ...batch, entries: [] }, restored: 0, details };
      return {
        kind: remaining.length ? "remaining" : "done",
        batch: { ...batch, entries: remaining },
        details,
        restored,
      };
    } finally {
      keys.forEach((key) => pending.delete(key));
    }
  };
}
