import i18next from "i18next";
import { enqueueSnackbar } from "notistack";
import { getFileInfo } from "../../api/api";
import { Metadata } from "../../api/explorer";
import { affects, shareRoot } from "../../hooks/useFileChanges";
import SessionManager from "../../session";
import type { FileChange } from "../../session/fileEvents";
import type { GeneralViewerState, GlobalStateSlice } from "../globalStateSlice";
import type { AppThunk } from "../store";

export function activeViewer(state: GlobalStateSlice): GeneralViewerState | undefined {
  return [
    state.codeViewer,
    state.markdownViewer,
    state.excalidrawViewer,
    state.drawIOViewer,
    state.imageEditor,
    state.photopeaViewer,
    state.wopiViewer,
    state.imageViewer,
    state.videoViewer,
    state.pdfViewer,
    state.epubViewer,
    state.modelViewer,
    state.archiveViewer,
    state.customViewer,
  ].find((viewer) => viewer?.open);
}

const notified = new WeakMap<GeneralViewerState, string>();
const pending = new WeakMap<GeneralViewerState, AbortController>();

// Preserve the editor's original file ID, previous version and unsaved content.
// Replacing the viewer's source would silently change its save precondition.
export function checkViewer(changes: FileChange[]): AppThunk {
  return async (dispatch, getState) => {
    const viewer = activeViewer(getState().globalState);
    const accountId = SessionManager.currentLoginOrNull()?.user.id;
    if (!viewer || !accountId) return;
    const { file } = viewer;
    const root = shareRoot(file.path);
    if (!affects(changes, root, "files", "shares", "revoked")) return;
    pending.get(viewer)?.abort();
    const controller = new AbortController();
    pending.set(viewer, controller);
    const current = () =>
      !controller.signal.aborted &&
      activeViewer(getState().globalState) === viewer &&
      SessionManager.currentLoginOrNull()?.user.id === accountId;
    let version = "unavailable";
    if (!changes.some((change) => change.kind === "revoked" && change.root === root)) {
      try {
        const latest = await dispatch(getFileInfo({ uri: file.path }, true, { accountId, signal: controller.signal }));
        if (latest.id === file.id) {
          if (latest.metadata?.[Metadata.upload_session_id] || latest.primary_entity === file.primary_entity) return;
          version = latest.primary_entity ?? latest.updated_at;
        }
      } catch (error) {
        if (![403, 404, 40016, 40044, 40069, 40083].includes((error as { code: number })?.code)) return;
      }
    }
    if (!current() || notified.get(viewer) === version) return;
    notified.set(viewer, version);
    enqueueSnackbar(i18next.t("application:fileManager.remoteFileChange"), { variant: "warning" });
  };
}
