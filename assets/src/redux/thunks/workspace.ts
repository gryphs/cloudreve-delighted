import type { FileResponse } from "../../api/explorer.ts";
import { updateWorkspace } from "../../api/workspace.ts";
import SessionManager from "../../session";
import { canStarSelection, isWorkspaceFile, maxWorkspaceSelection } from "../../util/workspace.ts";
import { setFilesStarred } from "../fileManagerSlice.ts";
import type { AppThunk } from "../store.ts";

export function setStarred(files: FileResponse[], starred: boolean): AppThunk<Promise<boolean>> {
  return async (dispatch) => {
    const userId = SessionManager.currentLoginOrNull()?.user.id;
    if (!canStarSelection(files, userId) || files.length > maxWorkspaceSelection) return false;
    const changed = files.filter((file) => !!file.starred !== starred);
    if (changed.length === 0) return true;
    await dispatch(
      updateWorkspace(
        changed.map((file) => file.id),
        { starred },
      ),
    );
    if (SessionManager.currentLoginOrNull()?.user.id !== userId) return false;
    dispatch(setFilesStarred({ files: changed, starred }));
    return true;
  };
}

export function recordWorkspaceOpen(file: FileResponse): AppThunk {
  return (dispatch) => {
    if (!isWorkspaceFile(file, SessionManager.currentLoginOrNull()?.user.id)) return;
    // History is best effort. Do not retry a delayed write after the user
    // has cleared history, switched accounts or revoked access.
    dispatch(updateWorkspace([file.id], { opened: true })).catch(() => {});
  };
}
