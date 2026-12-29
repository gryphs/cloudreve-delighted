import { useCallback, useEffect, useRef, useState } from "react";
import { FileResponse, FileType } from "../../../api/explorer";
import { getWorkspace, getWorkspaceItem, StorageView, WorkspaceView } from "../../../api/workspace";
import type { WorkspaceAction } from "../../../redux/fileManagerSlice";
import { useAppDispatch } from "../../../redux/hooks";
import { navigateFromWorkspace } from "../../../redux/thunks/filemanager";
import { isWorkspaceFile } from "../../../util/workspace";
import { useWorkspacePage } from "./useWorkspacePage";

const validCount = (value: number | undefined) => Number.isInteger(value) && (value ?? -1) >= 0;

// The workspace and storage rankings share a personal file lookup. Resolve by ID
// before navigating so a renamed file can be found without opening a replacement.
export function useOwnedPage(
  view: WorkspaceView | StorageView,
  accountId: string,
  initialQuery = "",
  resetSelection?: () => void,
) {
  const dispatch = useAppDispatch();
  const storage = view === "largest" || view === "versions";
  const [busy, setBusy] = useState(false);
  const [unavailable, setUnavailable] = useState(false);
  const action = useRef<AbortController>();
  const fetchPage = useCallback(
    async (query: string, token: string | undefined, signal: AbortSignal) => {
      const { files, pagination } = await dispatch(getWorkspace(view, query, token, signal));
      const rows = files.filter((file) => {
        if (!isWorkspaceFile(file, accountId)) return false;
        if (view === "reviews") return (file.open_threads ?? 0) > 0;
        if (!storage) return true;
        if (file.type !== FileType.file) return false;
        // A missing breakdown is not evidence that a file has no history.
        if (![file.size, file.history_bytes, file.history_count].every(validCount)) throw new Error();
        return view !== "versions" || (file.history_count ?? 0) > 0;
      });
      return { rows, pagination };
    },
    [accountId, dispatch, storage, view],
  );
  const {
    rows: files,
    setRows: setFiles,
    clearRows,
    sameAccount,
    paging,
  } = useWorkspacePage<FileResponse>(
    accountId,
    fetchPage,
    (append) => {
      if (action.current) return false;
      if (!append) resetSelection?.();
      setUnavailable(false);
      return true;
    },
    initialQuery,
    storage ? ["files", "storage"] : ["files", "starred", view === "reviews" ? "discussion" : view],
    busy,
  );
  useEffect(() => () => action.current?.abort(), []);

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

  const navigate = (id: string, action: WorkspaceAction) =>
    run(async (signal) => {
      try {
        const fresh = await dispatch(getWorkspaceItem(id, signal));
        if (signal.aborted || !sameAccount()) return;
        if (fresh?.id !== id || !isWorkspaceFile(fresh, accountId) || (storage && fresh.type !== FileType.file))
          throw new Error();
        dispatch(navigateFromWorkspace(fresh, action));
      } catch {
        if (!signal.aborted && sameAccount()) setUnavailable(true);
      }
    });

  return { files, setFiles, clearRows, sameAccount, paging, busy, unavailable, navigate, run };
}
