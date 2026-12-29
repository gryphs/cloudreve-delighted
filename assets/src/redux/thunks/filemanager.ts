import dayjs from "dayjs";
import i18next from "i18next";
import { enqueueSnackbar } from "notistack";
import { getFileInfo, getFileList, getUserCapacity, sendPatchViewSync } from "../../api/api.ts";
import { ExplorerView, FileResponse, FileType, ListResponse, NavigatorCapability } from "../../api/explorer.ts";
import { AppError } from "../../api/request";
import { getWorkspaceItem } from "../../api/workspace.ts";
import { shareRoot } from "../../hooks/useFileChanges.ts";
import { getActionOpt } from "../../component/FileManager/ContextMenu/useActionDisplayOpt.ts";
import { ListViewColumnSetting } from "../../component/FileManager/Explorer/ListView/Column.tsx";
import { FileManagerIndex } from "../../component/FileManager/FileManager.tsx";
import { getPaginationState } from "../../component/FileManager/Pagination/PaginationFooter.tsx";
import { MinPageSize } from "../../component/FileManager/TopBar/ViewOptionPopover.tsx";
import { SelectType } from "../../component/Uploader/core";
import { Task } from "../../component/Uploader/core/types.ts";
import { uploadPromisePool } from "../../component/Uploader/core/uploader/base.ts";
import { defaultPath } from "../../hooks/useNavigation.tsx";
import { router } from "../../router";
import SessionManager, { UserSettings } from "../../session";
import { getFileLinkedUri, sleep } from "../../util";
import Boolset from "../../util/boolset.ts";
import CrUri, { Filesystem, UriQuery } from "../../util/uri.ts";
import { isWorkspaceFile } from "../../util/workspace.ts";
import {
  appendListResponse,
  appendTreeCache,
  applyListResponse,
  clearMultiSelectHovered,
  clearSelected,
  closeContextMenu,
  ContextMenuTypes,
  Layouts,
  resetFileManager,
  setCapacity,
  setContextMenu,
  setFmError,
  setFmLoading,
  setGalleryWidth,
  setLayout,
  setListViewColumns,
  setMultiSelectHovered,
  setPage,
  setPagePrompt,
  setPageSize,
  setPathProps,
  setSelected,
  setShowThumb,
  setSortOption,
  setWorkspaceTarget,
  SingleManager,
  WorkspaceAction,
  WorkspaceTarget,
} from "../fileManagerSlice.ts";
import {
  closeImageViewer,
  closeSidebar,
  resetDialogs,
  selectForUpload,
  setPinFileDialog,
  setShareReadmeDetect,
  setUploadFromClipboardDialog,
  setUploadRawFiles,
  setVersionControlDialog,
} from "../globalStateSlice.ts";
import { Viewers, ViewersByID } from "../siteConfigSlice.ts";
import { AppThunk } from "../store.ts";
import { cancelSaveDialogs, deleteDialogPromisePool, promiseId } from "./dialog.ts";
import { deleteFile, openFile, openFileContextMenu, openSidebar } from "./file.ts";
import { queueLoadShareInfo } from "./share.ts";
import { openViewer } from "./viewer.ts";
import { recordWorkspaceOpen } from "./workspace.ts";

export function setTargetPath(index: number, path: string): AppThunk {
  return async (dispatch, _getState) => {
    try {
      const crUri = new CrUri(path);
      const pathElements = crUri.elements();
      const pure = crUri.pure_uri(UriQuery.category);
      dispatch(
        setPathProps({
          index,
          value: {
            path,
            path_elements: pathElements,
            path_root: crUri.base(),
            current_fs: crUri.fs(),
            pure_path_with_category: pure.toString().replace(/\/$/, ""),
            pure_path: crUri.pure_uri().toString(),
            path_root_with_category: pure.base(false),
            search_params: crUri.searchParams(),
          },
        }),
      );
    } catch (e) {
      dispatch(
        setFmError({
          index,
          value: e,
        }),
      );
      return;
    }
  };
}

// The folder picker and main explorer may fetch at the same time.
const currentRequests = new Map<number, symbol>();
const pendingNavigation = new Map<number, Promise<void>>();

export const navigationRequest = (index: number) => currentRequests.get(index);
export const navigationPending = (index: number) => pendingNavigation.get(index);
export const cancelNavigation = (index: number) => currentRequests.delete(index);

export interface NavigateReconcileOptions {
  next_page?: boolean;
  manual?: boolean;
  sync_view?: boolean;
}

const pageSize = (fm: SingleManager) => {
  let pageSize = Math.max(fm.pageSize, MinPageSize);
  return Math.min(fm.pageSize, fm.list?.props.max_page_size ?? pageSize);
};

export function beforePathChange(index: number): AppThunk {
  return async (dispatch, getState) => {
    const {
      globalState: { imageViewer },
    } = getState();
    if (imageViewer?.open && index == FileManagerIndex.main) {
      dispatch(closeImageViewer());
    }

    dispatch(clearSelected({ index, value: undefined }));
    dispatch(clearMultiSelectHovered({ index, value: undefined }));
  };
}

export function checkReadMeEnabled(index: number): AppThunk {
  return async (dispatch, getState) => {
    const { path, current_fs } = getState().fileManager[index];
    if (path && current_fs == Filesystem.share) {
      try {
        const info = await dispatch(queueLoadShareInfo(new CrUri(path), false));
        dispatch(setShareReadmeDetect(!!info?.show_readme && info.source_type === FileType.folder));
      } catch (e) {
        dispatch(setShareReadmeDetect(false));
      }
    } else {
      dispatch(setShareReadmeDetect(false));
    }
  };
}

export function checkOpenViewerQuery(index: number): AppThunk {
  return async (dispatch, getState) => {
    const currentUrl = new URL(window.location.href);
    const viewer = currentUrl.searchParams.get("viewer");
    const fileId = currentUrl.searchParams.get("open");
    const version = currentUrl.searchParams.get("version");
    const size = currentUrl.searchParams.get("size");

    // Clear viewer-related query parameters
    currentUrl.searchParams.delete("viewer");
    currentUrl.searchParams.delete("open");
    currentUrl.searchParams.delete("version");
    currentUrl.searchParams.delete("size");
    window.history.replaceState({}, "", currentUrl.toString());

    if (!fileId) {
      return;
    }

    const { files: list, pagination } = getState().fileManager[index]?.list ?? {};
    if (list) {
      const found = list.find((file) => file.id === fileId || file.path === fileId);
      if (found) {
        if (viewer && ViewersByID[viewer]) {
          dispatch(openViewer(found, ViewersByID[viewer], parseInt(size ?? "0"), version ?? undefined, true));
        } else {
          dispatch(openFile(index, found));
        }
        return;
      }
    }
  };
}

// Personal URLs can include the current account ID. The file manager strips
// this prefix when it navigates, so compare parent paths in the same form.
function workspaceParent(file: FileResponse) {
  return new CrUri(file.path).setUsername("").parent().pure_uri().toString();
}

// This only runs after a successful, explicit navigation. Listing a folder for
// the tree, a file picker, a search or a background refresh does not count.
function completeWorkspaceNavigation(target: WorkspaceTarget, list: ListResponse): AppThunk {
  return async (dispatch, getState) => {
    const index = FileManagerIndex.main;
    const isCurrent = () =>
      getState().fileManager[index].list === list &&
      getState().fileManager[index].path === target.path &&
      SessionManager.currentLoginOrNull()?.user.id === target.accountId;
    if (!isCurrent()) return;
    if (target.action === "enter") {
      if (list.parent?.id === target.id) dispatch(recordWorkspaceOpen(list.parent));
      return;
    }

    // The target may be beyond the first page. Resolve it by ID rather than
    // scanning the whole directory or falling back to a name that was reused.
    let file = list.files.find((f) => f.id === target.id);
    const inPage = !!file;
    if (!file && (list.pagination.next_token || (list.pagination.total_items ?? 0) > list.files.length)) {
      try {
        file = await dispatch(getWorkspaceItem(target.id));
      } catch {
        // A missing file and one that became inaccessible have the same UI.
      }
      if (!isCurrent()) return;
    }
    if (
      !file ||
      file.id !== target.id ||
      !isWorkspaceFile(file, target.accountId) ||
      workspaceParent(file) !== target.path ||
      (target.action === "versions" &&
        (file.type !== FileType.file || !new Boolset(file.capability).enabled(NavigatorCapability.version_control))) ||
      (target.action === "details" && !new Boolset(file.capability).enabled(NavigatorCapability.info)) ||
      (target.action === "discussion" && !new Boolset(file.capability).enabled(NavigatorCapability.comment))
    ) {
      enqueueSnackbar(i18next.t("application:workspace.unavailable"), { variant: "warning" });
      return;
    }
    if (target.action === "open") {
      dispatch(openFile(index, file));
      return;
    }
    if (inPage) dispatch(setSelected({ index, value: [file] }));
    if (target.action === "versions") {
      dispatch(setVersionControlDialog({ open: true, file }));
      return;
    }
    if (target.action !== "locate") dispatch(openSidebar(index, file, target.action));
    else if (!inPage) dispatch(openSidebar(index, file));
  };
}

export function navigateReconcile(index: number, opt?: NavigateReconcileOptions): AppThunk<Promise<void>> {
  return (dispatch) => {
    const previous = navigationRequest(index);
    const request = dispatch(loadNavigation(index, opt));
    // Ignored "more" clicks must not replace the real in-flight navigation.
    if (previous === navigationRequest(index)) return request;
    pendingNavigation.set(index, request);
    return request.finally(() => {
      if (pendingNavigation.get(index) === request) pendingNavigation.delete(index);
    });
  };
}

export function listRequest(fm: SingleManager, page?: number, nextPageToken?: string) {
  const view = localCustomView[fm.pure_path ?? ""];
  const local = SessionManager.currentLoginOrNull()?.user.disable_view_sync || view;
  return {
    next_page_token: nextPageToken,
    uri: fm.path!,
    page,
    ...(local
      ? {
          page_size: view?.page_size ?? pageSize(fm),
          order_by: view?.order ?? fm.sortBy,
          order_direction: view?.order_direction ?? fm.sortDirection,
        }
      : {}),
  };
}

export function sortListing(fm: SingleManager, list: ListResponse) {
  const view = list.view ?? localCustomView[fm.pure_path ?? ""];
  if (view?.order === "name" && !list.pagination.page && !getPaginationState(list.pagination).moreItems) {
    list.files = sortByLocalCompare(list.files, list.mixed_type, view.order_direction === "desc");
  }
}

export function applyListView(
  dispatch: Parameters<AppThunk>[0],
  index: number,
  listRes: ListResponse,
  currentView?: ExplorerView,
) {
  if (listRes.view) {
    // Apply view setting from cloud
    dispatch(setPageSize({ index, value: listRes.view.page_size }));
    dispatch(
      setSortOption({ index, value: [listRes.view.order ?? "created_at", listRes.view.order_direction ?? "asc"] }),
    );
    if (!currentView) {
      dispatch(setShowThumb({ index, value: !!listRes.view.thumbnail }));
      dispatch(setLayout({ index, value: listRes.view.view ?? Layouts.grid }));
      dispatch(
        setListViewColumns(listRes.view.columns ?? SessionManager.getWithFallback(UserSettings.ListViewColumns)),
      );
      dispatch(
        setGalleryWidth({
          index,
          value: listRes.view.gallery_width ?? SessionManager.getWithFallback(UserSettings.GalleryWidth),
        }),
      );
    }
  }

  if (currentView) {
    // Apply view setting from local cache
    dispatch(setShowThumb({ index, value: !!currentView.thumbnail }));
    dispatch(setLayout({ index, value: currentView.view ?? Layouts.grid }));
    dispatch(setListViewColumns(currentView.columns ?? SessionManager.getWithFallback(UserSettings.ListViewColumns)));
    dispatch(
      setGalleryWidth({
        index,
        value: currentView.gallery_width ?? SessionManager.getWithFallback(UserSettings.GalleryWidth),
      }),
    );
  }
}

function loadNavigation(index: number, opt?: NavigateReconcileOptions): AppThunk<Promise<void>> {
  return async (dispatch, getState) => {
    const timeNow = dayjs().valueOf();
    const { fileManager } = getState();
    const { path, list, pure_path, workspaceTarget, pagePrompt, loading, sessionRevision } = fileManager[index];
    if (!path) {
      return;
    }

    if (
      opt?.next_page &&
      (loading || !list?.pagination.next_token || (pagePrompt && (!opt.manual || pagePrompt === "loading")))
    )
      return;
    const currentLogin = SessionManager.currentLoginOrNull();
    const accountId = currentLogin?.user.id;
    const token = Symbol();
    currentRequests.set(index, token);
    const active = () =>
      currentRequests.get(index) === token &&
      getState().fileManager[index].path === path &&
      getState().fileManager[index].sessionRevision === sessionRevision &&
      SessionManager.currentLoginOrNull()?.user.id === accountId;
    if (!opt?.next_page) {
      if (pagePrompt) dispatch(setPagePrompt({ index, value: undefined }));
      dispatch(setFmLoading({ index, value: true }));
    } else if (pagePrompt) {
      dispatch(setPagePrompt({ index, value: "loading" }));
    }
    dispatch(setFmError({ index, value: undefined }));

    if (opt?.sync_view) {
      try {
        await dispatch(syncViewSettings(index));
      } catch (e) {}
    }

    if (!active()) return;
    const currentView = localCustomView[pure_path ?? ""];

    let listRes: ListResponse | null = null;
    try {
      listRes = await dispatch(
        getFileList(
          listRequest(
            fileManager[index],
            list?.pagination.page,
            opt?.next_page ? list?.pagination.next_token : undefined,
          ),
        ),
      );
      if (!active()) return;
      if (!opt?.next_page) sortListing(fileManager[index], listRes);
    } catch (e) {
      if (active()) {
        const status = (e as { response?: { status?: number } } | undefined)?.response?.status;
        if (opt?.next_page && !(e instanceof AppError) && (!status || status >= 500)) {
          dispatch(setPagePrompt({ index, value: "retry" }));
          return;
        }
        if (pagePrompt) dispatch(setPagePrompt({ index, value: undefined }));
        if (workspaceTarget && getState().fileManager[index].workspaceTarget === workspaceTarget) {
          dispatch(setWorkspaceTarget(undefined));
        }
        dispatch(
          setFmError({
            index,
            value: e,
          }),
        );
        return;
      }
    } finally {
      if (active()) {
        dispatch(setFmLoading({ index, value: false }));
      }
    }

    // Check if current request is stale
    if (!active()) {
      return;
    }

    if (listRes) {
      const fsUri = new CrUri(path);
      dispatch(
        appendTreeCache({
          index,
          value: [listRes.files, fsUri.is_search() ? undefined : path],
        }),
      );

      applyListView(dispatch, index, listRes, currentView);

      if (opt && opt.next_page) {
        dispatch(appendListResponse({ index, value: listRes }));
      } else {
        if (listRes.pagination.total_items) {
          // check if page is overflow
          const totalPages = Math.ceil(listRes.pagination.total_items / listRes.pagination.page_size) - 1;
          if (listRes.pagination.page > totalPages) {
            dispatch(changePage(index, totalPages));
            return;
          }
        }

        // Fill in minimum 150ms for transition animation
        const timeDiff = dayjs().valueOf() - timeNow;
        if (timeDiff > 0 && timeDiff < 140) {
          await sleep(140 - timeDiff);
        }
        if (!active()) return;
        dispatch(applyListResponse({ index, value: listRes }));
        if (workspaceTarget && getState().fileManager[index].workspaceTarget === workspaceTarget) {
          dispatch(setWorkspaceTarget(undefined));
          dispatch(completeWorkspaceNavigation(workspaceTarget, listRes));
        }
      }
    }
  };
}

export function loadMorePages(index: number): AppThunk {
  return async (dispatch, getState) => {
    const fm = getState().fileManager[index];
    if (fm.list?.pagination.next_token) {
      dispatch(navigateReconcile(index, { next_page: true }));
    } else {
      dispatch(changePage(index, (fm.list?.pagination.page ?? 0) + 1));
    }
  };
}

const treeReads = new Map<number, Map<string, AbortController>>();

export function cancelTreeReads(root?: string) {
  for (const reads of treeReads.values()) {
    for (const [path, controller] of reads) {
      if (shareRoot(path) === root) {
        controller.abort();
        reads.delete(path);
      }
    }
  }
}

export function loadChild(index: number, path: string, beforeLoad?: () => void, live = false): AppThunk {
  return async (dispatch, getState) => {
    const fm = getState().fileManager[index];
    const accountId = SessionManager.currentLoginOrNull()?.user.id;
    const current = fm.tree[path];
    if (current?.children && !current.stale) return;
    // The open directory is already being read with its full page range.
    if (live && (!accountId || (path === fm.path && fm.list && !fm.showError))) return;
    const reads = treeReads.get(index) ?? new Map<string, AbortController>();
    if (reads.has(path)) return;
    const controller = new AbortController();
    reads.set(path, controller);
    treeReads.set(index, reads);
    try {
      if (beforeLoad) {
        beforeLoad();
      }
      const listRes = await dispatch(
        getFileList(
          {
            page_size: pageSize(fm),
            uri: path,
            order_by: fm.sortBy,
            order_direction: fm.sortDirection,
          },
          true,
          live && accountId ? { accountId, signal: controller.signal } : undefined,
        ),
      );
      if (
        !controller.signal.aborted &&
        SessionManager.currentLoginOrNull()?.user.id === accountId &&
        fm.treeRevision === getState().fileManager[index].treeRevision
      ) {
        dispatch(appendTreeCache({ index, value: [listRes.files, path] }));
      }
    } catch {
      // Tree prefetch is optional. Do not log request details containing a share URI.
    } finally {
      if (reads.get(path) === controller) reads.delete(path);
    }
  };
}

export function changePageSize(index: number, pageSize: number): AppThunk {
  return async (dispatch, _getState) => {
    SessionManager.set(UserSettings.PageSize, pageSize);
    dispatch(setPageSize({ index, value: pageSize }));
    dispatch(navigateReconcile(index, { sync_view: true }));
  };
}

export function changePage(index: number, page: number): AppThunk {
  return async (dispatch, _getState) => {
    dispatch(setPage({ index, value: page }));
    dispatch(navigateReconcile(index));
  };
}

export function changeSortOption(index: number, sortBy: string, sortDirection: string): AppThunk {
  return async (dispatch, _getState) => {
    dispatch(setSortOption({ index, value: [sortBy, sortDirection] }));
    SessionManager.set(UserSettings.SortBy, sortBy);
    SessionManager.set(UserSettings.SortDirection, sortDirection);
    dispatch(navigateReconcile(index, { sync_view: true }));
  };
}

export function updateUserCapacity(index: number, ifIdle = false, background = false): AppThunk<Promise<void>> {
  return async (dispatch, getState) => {
    const accountId = SessionManager.currentLoginOrNull()?.user.id;
    if (!accountId) return;
    const previous = getState().fileManager[index].capacity;
    const sameAccount = previous?.accountId === accountId;
    // The drawer and settings mount together. A refresh after a write always
    // supersedes that read, even when it is still pending.
    if (ifIdle && sameAccount && previous.status === "loading") return;
    const data = sameAccount ? previous.data : undefined;
    dispatch(setCapacity({ index, value: { accountId, status: "loading", data } }));
    const pending = getState().fileManager[index].capacity;
    const current = () =>
      pending === getState().fileManager[index].capacity && accountId === SessionManager.currentLoginOrNull()?.user.id;
    try {
      const capacity = await dispatch(background ? getUserCapacity(accountId) : getUserCapacity());
      if (current()) dispatch(setCapacity({ index, value: { accountId, status: "ready", data: capacity } }));
    } catch {
      if (current()) dispatch(setCapacity({ index, value: { accountId, status: "failed", data } }));
    }
  };
}

export function fileHovered(index: number, file: FileResponse, hovered: boolean): AppThunk {
  return async (dispatch, getState) => {
    const fileManager = getState().fileManager[index];
    const hasFileSelected = Object.keys(fileManager.selected).length > 0;
    if (!hasFileSelected && hovered) {
      return;
    }
    dispatch(setMultiSelectHovered({ index, value: [file.path, hovered] }));
  };
}

export function refreshFileList(index: number): AppThunk {
  return async (dispatch, _getState) => {
    dispatch(closeContextMenu({ index, value: undefined }));
    await dispatch(navigateReconcile(index));
    dispatch(clearSelected({ index, value: undefined }));
  };
}

export function openEmptyContextMenu(index: number, e: React.MouseEvent<HTMLElement>): AppThunk {
  return async (dispatch, _getState) => {
    e.preventDefault();
    const { x, y } = { x: e.clientX, y: e.clientY };
    dispatch(clearSelected({ index, value: undefined }));
    dispatch(
      setContextMenu({
        index,
        value: {
          open: true,
          pos: { x, y },
          type: ContextMenuTypes.empty,
          fmIndex: index,
          targets: undefined,
        },
      }),
    );
  };
}

export function openNewContextMenu(index: number, e: React.MouseEvent<HTMLElement>): AppThunk {
  return async (dispatch, _getState) => {
    e.preventDefault();
    const rect = e.currentTarget.getBoundingClientRect();
    const { x, y } = { x: rect.x, y: rect.bottom };
    dispatch(
      setContextMenu({
        index,
        value: {
          open: true,
          pos: { x, y },
          type: ContextMenuTypes.new,
          fmIndex: index,
          targets: undefined,
        },
      }),
    );
  };
}

export function pinCurrentView(index: number): AppThunk {
  return async (dispatch, getState) => {
    const path = getState().fileManager[index].path;
    dispatch(setPinFileDialog({ open: true, uri: path }));
  };
}

export function navigateFromWorkspace(file: FileResponse, action: WorkspaceAction): AppThunk {
  return (dispatch) => {
    const accountId = SessionManager.currentLoginOrNull()?.user.id;
    if (!accountId || !isWorkspaceFile(file, accountId)) return;
    if (action === "open" && file.type === FileType.folder) {
      dispatch(openFile(FileManagerIndex.main, file));
      return;
    }
    const path = workspaceParent(file);
    dispatch(setWorkspaceTarget({ action, id: file.id, accountId, path }));
    dispatch(navigateToPath(FileManagerIndex.main, path));
  };
}

export function navigateToPath(
  index: number,
  path: string,
  file: FileResponse | undefined = undefined,
  newTab: boolean = false,
): AppThunk {
  return async (dispatch, getState) => {
    if (file) {
      path = getFileLinkedUri(file);
    }

    try {
      const crUri = new CrUri(path);
      const currentUser = SessionManager.currentLoginOrNull();
      if (crUri.id() && crUri.fs() == Filesystem.my && currentUser && currentUser.user.id == crUri.id()) {
        crUri.setUsername("");
        path = crUri.toString();
      }
    } catch (e) {}

    if (index == FileManagerIndex.selector) {
      return dispatch(setTargetPath(index, path));
    }

    const s = new URLSearchParams("?path=" + encodeURIComponent(path));
    const uri = "/home?" + s.toString();
    if (newTab) {
      // Open in new tab
      window.open(uri, "_blank");
      return;
    }
    const accountId = SessionManager.currentLoginOrNull()?.user.id;
    if (
      accountId &&
      file?.type === FileType.folder &&
      path !== getState().fileManager[index].path &&
      isWorkspaceFile(file, accountId)
    ) {
      dispatch(setWorkspaceTarget({ action: "enter", id: file.id, accountId, path }));
    }
    router.navigate(uri);
  };
}

export function retrySharePassword(index: number, password: string): AppThunk {
  return async (dispatch, getState) => {
    const { fileManager } = getState();
    const fm = fileManager[index];
    if (!fm.path) {
      return;
    }
    const crUri = new CrUri(fm.path);
    crUri.setPassword(password);

    dispatch(navigateToPath(index, crUri.toString()));
  };
}

export function searchMetadata(
  index: number,
  metaKey: string,
  metaValue?: string,
  newTab?: boolean,
  strongMatch?: boolean,
): AppThunk {
  return async (dispatch, getState) => {
    const { fileManager } = getState();
    const fm = fileManager[index];
    const root = fm.path_root;
    if (!root) {
      return;
    }

    const rootUri = new CrUri(root);
    rootUri.addQuery(
      (strongMatch ? UriQuery.metadata_strong_match : UriQuery.metadata_prefix) + metaKey,
      metaValue ?? "",
    );
    dispatch(navigateToPath(index, rootUri.toString(), undefined, newTab));
  };
}

export function uploadClicked(index: number, type: SelectType): AppThunk {
  return async (dispatch, _getState) => {
    dispatch(closeContextMenu({ index, value: undefined }));
    dispatch(selectForUpload({ type }));
  };
}

export function uploadFromClipboard(index: number): AppThunk {
  return async (dispatch, _getState) => {
    dispatch(closeContextMenu({ index, value: undefined }));
    dispatch(setUploadFromClipboardDialog(true));
  };
}

export function resetFm(index: number): AppThunk {
  return async (dispatch, getState) => {
    const pending = getState().fileManager[index].deleteFileModalPromiseId;
    if (pending) deleteDialogPromisePool[pending]?.reject("cancel");
    currentRequests.delete(index);
    dispatch(resetFileManager(index));
    if (index === FileManagerIndex.main) dispatch(closeSidebar());
    if (getState().globalState.staleVersionDialogOpen || getState().globalState.saveAsDialogOpen) cancelSaveDialogs();
    dispatch(resetDialogs());
  };
}

export function clearSearch(index: number): AppThunk {
  return async (dispatch, getState) => {
    dispatch(navigateToPath(index, getState().fileManager[index]?.pure_path ?? defaultPath));
  };
}

export function selectAll(index: number): AppThunk {
  return async (dispatch, getState) => {
    const fm = getState().fileManager[index];
    const files = fm.list?.files;
    if (!files) {
      return;
    }
    dispatch(setSelected({ index, value: files }));
  };
}

export function shortCutDelete(index: number): AppThunk {
  return async (dispatch, getState) => {
    const selected = Object.values(getState().fileManager[index].selected);
    const actionOpt = getActionOpt(selected, Viewers);
    if (actionOpt.showDelete) {
      dispatch(deleteFile(index, selected));
    }
  };
}

export function inverseSelection(index: number): AppThunk {
  return async (dispatch, getState) => {
    const fm = getState().fileManager[index];
    const files = fm.list?.files;
    if (!files) {
      return;
    }
    const selected = Object.values(fm.selected);
    const newSelected = files.filter((file) => !selected.includes(file));
    dispatch(setSelected({ index, value: newSelected }));
  };
}

export function openContextUrlFromUri(index: number, uri: string, e: React.MouseEvent<HTMLElement>): AppThunk {
  return async (dispatch, getState) => {
    // try get file from tree cache
    let file = getState().fileManager[index].tree[uri]?.file;
    if (!file) {
      try {
        file = await dispatch(getFileInfo({ uri }));
      } catch (e) {
        return;
      }
    }

    dispatch(openFileContextMenu(index, file, true, e, ContextMenuTypes.file, false));
  };
}

export function setThumbToggle(index: number, value: boolean): AppThunk {
  return async (dispatch, _getState) => {
    dispatch(setFmLoading({ index, value: true }));
    await dispatch(syncViewSettings(index, undefined, undefined, value));
    dispatch(setShowThumb({ index: index, value: value }));
    SessionManager.set(UserSettings.ShowThumb, value);
    dispatch(setFmLoading({ index, value: false }));
  };
}

export function setLayoutSetting(index: number, value: string): AppThunk {
  return async (dispatch, _getState) => {
    dispatch(setFmLoading({ index, value: true }));
    dispatch(setLayout({ index: index, value: value }));
    SessionManager.set(UserSettings.Layout, value);
    await dispatch(syncViewSettings(index));
    dispatch(setFmLoading({ index, value: false }));
  };
}

let localCustomView: Record<string, ExplorerView> = {};

export const localViewFor = (fm: SingleManager) => localCustomView[fm.pure_path ?? ""];

export const clearLocalCustomView = () => {
  localCustomView = {};
};

export function syncViewSettings(
  index: number,
  columns?: ListViewColumnSetting[],
  galleryWidth?: number,
  thumbOff?: boolean,
): AppThunk {
  return async (dispatch, getState) => {
    const fm = getState().fileManager[index];
    const currentLogin = SessionManager.currentLoginOrNull();
    if (!fm.list || !fm.pure_path) {
      return;
    }
    const parent = fm.list.parent;
    const crUri = new CrUri(fm.pure_path);
    const shouldUpdatedView =
      currentLogin &&
      !currentLogin.user.disable_view_sync &&
      (parent?.owned || crUri.fs() == Filesystem.trash || crUri.fs() == Filesystem.shared_with_me);

    const currentView: ExplorerView = {
      page_size: Math.max(MinPageSize, pageSize(fm)),
      order: fm.sortBy ?? "created_at",
      order_direction: fm.sortDirection ?? "asc",
      view: fm.layout ?? Layouts.grid,
      thumbnail: thumbOff ?? fm.showThumb,
      columns: columns ?? fm.listViewColumns,
      gallery_width: galleryWidth ?? fm.galleryWidth ?? 110,
    };

    if (shouldUpdatedView) {
      await dispatch(
        sendPatchViewSync({
          uri: fm.pure_path,
          view: currentView,
        }),
      );
    } else {
      localCustomView[fm.pure_path] = currentView;
    }
  };
}

export function applyListColumns(index: number, columns: ListViewColumnSetting[]): AppThunk {
  return async (dispatch, _getState) => {
    dispatch(setListViewColumns(columns));
    SessionManager.set(UserSettings.ListViewColumns, columns);
    dispatch(syncViewSettings(index, columns));
  };
}

export function applyGalleryWidth(index: number, width: number): AppThunk {
  return async (dispatch, _getState) => {
    dispatch(setFmLoading({ index, value: true }));
    await dispatch(syncViewSettings(index, undefined, width));
    dispatch(setGalleryWidth({ index, value: width }));
    SessionManager.set(UserSettings.GalleryWidth, width);
    dispatch(setFmLoading({ index, value: false }));
  };
}

export function uploadRawFile(files: File): AppThunk<Promise<Task>> {
  return async (dispatch, _getState) => {
    const id = promiseId();
    return new Promise<Task>((resolve, reject) => {
      uploadPromisePool[id] = { resolve, reject };
      dispatch(
        setUploadRawFiles({
          files: [files],
          promiseId: [id],
        }),
      );
    });
  };
}

function sortByLocalCompare(files: FileResponse[], mixed?: boolean, isDesc?: boolean): FileResponse[] {
  if (files.length === 0) {
    return files;
  }

  const descending = isDesc ?? false;

  // If mixed is true, sort all files together
  if (mixed) {
    return files.slice().sort((a, b) => {
      const result = a.name.localeCompare(b.name);
      return descending ? -result : result;
    });
  }

  // If mixed is false, separate folders and files, then sort each part
  const sortedFiles = files.slice();

  // Binary search to find the division between folders and files
  let left = 0;
  let right = sortedFiles.length - 1;
  let divisionIndex = -1;

  // First, we need to find if there's a division at all
  let hasFolder = false;
  let hasFile = false;
  for (const file of sortedFiles) {
    if (file.type === FileType.folder) hasFolder = true;
    if (file.type === FileType.file) hasFile = true;
  }

  if (!hasFolder || !hasFile) {
    // All items are the same type, just sort normally
    return sortedFiles.sort((a, b) => {
      const result = a.name.localeCompare(b.name, navigator.languages[0] || navigator.language, {
        numeric: true,
        ignorePunctuation: true,
      });
      return descending ? -result : result;
    });
  }

  // Find the division using binary search
  // We're looking for the first file (type 0) after folders (type 1)
  while (left <= right) {
    const mid = Math.floor((left + right) / 2);

    if (sortedFiles[mid].type === FileType.folder) {
      // Check if next item is a file
      if (mid + 1 < sortedFiles.length && sortedFiles[mid + 1].type === FileType.file) {
        divisionIndex = mid + 1;
        break;
      }
      left = mid + 1;
    } else {
      // This is a file, look left for the division
      if (mid === 0 || sortedFiles[mid - 1].type === FileType.folder) {
        divisionIndex = mid;
        break;
      }
      right = mid - 1;
    }
  }

  // If no clear division found, fallback to linear search
  if (divisionIndex === -1) {
    for (let i = 0; i < sortedFiles.length; i++) {
      if (sortedFiles[i].type === FileType.file) {
        divisionIndex = i;
        break;
      }
    }
  }

  let folders: FileResponse[] = [];
  let filesOnly: FileResponse[] = [];

  if (divisionIndex === -1) {
    // All are folders
    folders = sortedFiles;
  } else if (divisionIndex === 0) {
    // All are files
    filesOnly = sortedFiles;
  } else {
    // Split into folders and files
    folders = sortedFiles.slice(0, divisionIndex);
    filesOnly = sortedFiles.slice(divisionIndex);
  }

  // Sort folders by name
  folders.sort((a, b) => {
    const result = a.name.localeCompare(b.name, navigator.languages[0] || navigator.language, {
      numeric: true,
      ignorePunctuation: true,
    });
    return descending ? -result : result;
  });

  // Sort files by name
  filesOnly.sort((a, b) => {
    const result = a.name.localeCompare(b.name, navigator.languages[0] || navigator.language, {
      numeric: true,
      ignorePunctuation: true,
    });
    return descending ? -result : result;
  });

  // Return folders first, then files
  return [...folders, ...filesOnly];
}
