import i18next from "i18next";
import { closeSnackbar, enqueueSnackbar, SnackbarKey } from "notistack";
import { getFileInfo, getFileList, getShareInfo, sendCreateShare, sendUpdateShare } from "../../api/api.ts";
import { FileResponse, Share, ShareCreateService } from "../../api/explorer.ts";
import { DefaultCloseAction, OpenReadMeAction } from "../../component/Common/Snackbar/snackbar.tsx";
import { ShareSetting } from "../../component/FileManager/Dialogs/Share/ShareSetting.tsx";
import { getPaginationState } from "../../component/FileManager/Pagination/PaginationFooter.tsx";
import SessionManager from "../../session";
import CrUri from "../../util/uri.ts";
import { fileUpdated } from "../fileManagerSlice.ts";
import {
  addShareInfo,
  invalidateShareInfo,
  closeShareReadme,
  notifyShareUpdated,
  setManageShareDialog,
  setShareLinkDialog,
  setShareReadmeOpen,
} from "../globalStateSlice.ts";
import { AppThunk } from "../store.ts";
import { longRunningTaskWithSnackbar } from "./file.ts";

export function createOrUpdateShareLink(
  index: number,
  file: FileResponse,
  setting: ShareSetting,
  existed?: string,
): AppThunk<Promise<string>> {
  return async (dispatch, getState) => {
    const trimmedNote = setting.note_enabled ? setting.note?.replace(/[\r\n]+/g, " ").trim() : undefined;
    const req: ShareCreateService = {
      uri: file.path,
      file_id: file.id,
      is_private: setting.is_private,
      password: setting.is_private && setting.use_custom_password ? setting.password : undefined,
      share_view: setting.share_view,
      access: setting.access,
      price: setting.price,
      show_readme: setting.show_readme,
      downloads: setting.downloads && setting.downloads_val.value > 0 ? setting.downloads_val.value : undefined,
      expire: setting.expires && setting.expires_val.value > 0 ? setting.expires_val.value : undefined,
      keep_downloads: setting.keep_downloads,
      keep_expire: setting.keep_expire,
      note: trimmedNote || undefined,
    };

    const res = await dispatch(existed ? sendUpdateShare(req, existed) : sendCreateShare(req));
    dispatch(
      fileUpdated({
        index,
        value: [
          {
            file: { ...file, shared: true },
            oldPath: file.path,
          },
        ],
      }),
    );

    if (existed) {
      dispatch(notifyShareUpdated({ id: existed, note: trimmedNote || undefined }));
      const {
        globalState: { manageShareDialogOpen, manageShareDialogFile },
      } = getState();
      if (manageShareDialogOpen && manageShareDialogFile?.path === file.path) {
        dispatch(
          setManageShareDialog({
            open: true,
            file: {
              ...manageShareDialogFile,
              extended_info: undefined,
            },
          }),
        );
      }
    }

    return res;
  };
}

const shareInfoRequests = new Map<string, Promise<Share>>();
const shareRefreshes = new Map<string, { dirty: boolean }>();

export const shareInfoKey = (uri: CrUri, countViews = false) => `${uri.id()}/${uri.password()}/${countViews}`;

export function queueLoadShareInfo(uri: CrUri, countViews = false, force = false): AppThunk<Promise<Share>> {
  return async (dispatch, getState) => {
    const id = shareInfoKey(uri, countViews);
    const cached = getState().globalState.shareInfo[id];
    if (cached && !force) return cached;
    const session = SessionManager.currentLoginOrNull();
    const revision = getState().fileManager[0].sessionRevision;
    const key = `${revision}/${id}`;
    const pending = shareInfoRequests.get(key);
    if (pending && !force) return pending;
    const request = dispatch(
      getShareInfo(uri.id(), uri.password(), countViews, undefined, force ? session?.user.id : undefined),
    )
      .then((info) => {
        if (
          shareInfoRequests.get(key) !== request ||
          revision !== getState().fileManager[0].sessionRevision ||
          SessionManager.currentLoginOrNull() !== session
        )
          throw new Error("Share request superseded");
        dispatch(addShareInfo({ id, info }));
        const counted = shareInfoKey(uri, true);
        if (force && getState().globalState.shareInfo[counted]) dispatch(addShareInfo({ id: counted, info }));
        return info;
      })
      .finally(() => {
        if (shareInfoRequests.get(key) === request) shareInfoRequests.delete(key);
      });
    shareInfoRequests.set(key, request);
    return request;
  };
}

export function refreshShareInfo(root: string, revoked: boolean): AppThunk {
  return async (dispatch, getState) => {
    const uri = new CrUri(root);
    const revision = getState().fileManager[0].sessionRevision;
    const prefix = revision + "/" + uri.id() + "/";
    if (revoked) {
      for (const requests of [shareInfoRequests, shareRefreshes]) {
        for (const key of requests.keys()) {
          if (key.startsWith(prefix)) requests.delete(key);
        }
      }
      dispatch(invalidateShareInfo(uri.id()));
      return;
    }
    const session = SessionManager.currentLoginOrNull();
    if (!session) return;
    const key = revision + "/" + shareInfoKey(uri);
    const pending = shareRefreshes.get(key);
    if (pending) {
      pending.dirty = true;
      return;
    }
    const refresh = { dirty: false };
    shareRefreshes.set(key, refresh);
    const active = () =>
      shareRefreshes.get(key) === refresh &&
      revision === getState().fileManager[0].sessionRevision &&
      session === SessionManager.currentLoginOrNull();
    try {
      // Let the initial navigation (including its single visit) finish first.
      // Silent checks must not cancel it or increase the visit counter.
      await Promise.allSettled([
        shareInfoRequests.get(key),
        shareInfoRequests.get(revision + "/" + shareInfoKey(uri, true)),
      ]);
      while (active()) {
        refresh.dirty = false;
        await dispatch(queueLoadShareInfo(uri, false, true)).catch(() => {});
        if (!refresh.dirty) break;
      }
    } finally {
      if (shareRefreshes.get(key) === refresh) shareRefreshes.delete(key);
    }
  };
}

export function openShareEditByID(shareId: string, password?: string, singleFile?: boolean): AppThunk {
  return async (dispatch) => {
    try {
      const { share, file } = await longRunningTaskWithSnackbar(
        dispatch(getFileAndShareById(shareId, password, singleFile)),
        "application:uploader.processing",
      );
      dispatch(
        setShareLinkDialog({
          open: true,
          file: file,
          share: share,
        }),
      );
    } catch (e) {
      console.log(e);
      return;
    }
  };
}

// Priority from high to low
const supportedReadMeFiles = ["README.md", "README.txt"];

export function detectReadMe(index: number, isTablet: boolean): AppThunk<Promise<void>> {
  return async (dispatch, getState) => {
    const { files: list, pagination } = getState().fileManager[index]?.list ?? {};
    if (list) {
      // Find readme file from highest to lowest priority
      for (const readmeFile of supportedReadMeFiles) {
        const found = list.find((file) => file.name === readmeFile);
        if (found) {
          dispatch(tryOpenReadMe(found, isTablet));
          return;
        }
      }
    }

    // Not found in current file list, try to get file directly
    const path = getState().fileManager[index]?.pure_path;
    const hasMorePages = getPaginationState(pagination).moreItems;
    if (path && hasMorePages) {
      const uri = new CrUri(path);
      for (const readmeFile of supportedReadMeFiles) {
        try {
          const file = await dispatch(getFileInfo({ uri: uri.join(readmeFile).toString() }, true));
          if (file) {
            dispatch(tryOpenReadMe(file, isTablet));
            return;
          }
        } catch (e) {}
      }
    }
    dispatch(closeShareReadme());
  };
}

let snackbarId: SnackbarKey | undefined = undefined;

function tryOpenReadMe(file: FileResponse, askForConfirmation?: boolean): AppThunk<Promise<void>> {
  return async (dispatch) => {
    if (askForConfirmation) {
      dispatch(setShareReadmeOpen({ open: false, target: file }));
      if (snackbarId) {
        closeSnackbar(snackbarId);
      }
      snackbarId = enqueueSnackbar({
        message: "README.md",
        variant: "file",
        file,
        action: OpenReadMeAction(file),
      });
    } else {
      dispatch(setShareReadmeOpen({ open: true, target: file }));
    }
  };
}

function getFileAndShareById(
  shareId: string,
  password?: string,
  singleFile?: boolean,
): AppThunk<
  Promise<{
    share: Share;
    file: FileResponse;
  }>
> {
  return async (dispatch) => {
    let share: Share | undefined;
    try {
      share = await dispatch(getShareInfo(shareId, password, false, true));
    } catch (e) {
      enqueueSnackbar({
        message: i18next.t("application:share.shareNotExist"),
        variant: "error",
        action: DefaultCloseAction,
      });
      throw e;
    }

    let file: FileResponse | undefined = undefined;
    if (singleFile) {
      const root = new CrUri(share.source_uri ?? "");
      file = await dispatch(getFileInfo({ uri: root.join(share.name ?? "").toString() }));
    } else {
      file = await dispatch(getFileInfo({ uri: share.source_uri ?? "" }));
    }
    return { share, file };
  };
}
