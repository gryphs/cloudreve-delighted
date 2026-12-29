import { createSlice, PayloadAction } from "@reduxjs/toolkit";
import { FileResponse, FileThumbResponse, FileType, ListResponse } from "../api/explorer.ts";
import { AppError, Response } from "../api/request.ts";
import { Capacity } from "../api/user.ts";
import { ListViewColumnSetting } from "../component/FileManager/Explorer/ListView/Column.tsx";
import SessionManager, { UserSettings } from "../session";
import { SearchParam } from "../util/uri.ts";
import type { SidebarTab } from "./globalStateSlice.ts";

export const ContextMenuTypes = {
  empty: "empty",
  new: "new",
  file: "file",
  searchResult: "searchResult",
};

interface CapacitySnapshot {
  accountId: string;
  status: "loading" | "ready" | "failed";
  data?: Capacity;
}

export interface SingleManager {
  sessionRevision: number;
  treeRevision: number;
  // Consumed once after the matching folder loads. Never stored in URLs or
  // browser history, so a refresh or a back navigation cannot replay an open.
  workspaceTarget?: WorkspaceTarget;
  path?: string;
  previous_path?: string;
  pure_path?: string;
  pure_path_with_category?: string;
  path_root?: string;
  path_root_with_category?: string;
  path_elements?: string[];
  search_params?: SearchParam;
  showError: boolean;
  error?: Response<any>;
  loading: boolean;
  list?: ListResponse;
  loadedPages?: number;
  // Empty cursor pages require explicit continuation, even after appending
  // to a non-empty list. Automatic placeholders must not drain the cursor.
  pagePrompt?: "more" | "loading" | "retry";
  tree: {
    [key: string]: FmTreeItem;
  };
  current_fs?: string;
  capacity?: CapacitySnapshot;
  selected: {
    [key: string]: FileResponse;
  };

  // View
  layout?: string;
  showThumb: boolean;
  pageSize: number;
  sortBy?: string;
  sortDirection?: string;
  multiSelectHovered: {
    [key: string]: boolean;
  };
  galleryWidth: number;

  // Context Menu
  contextMenuOpen?: boolean;
  contextMenuPos?: { x: number; y: number };
  contextMenuType?: string;
  contextMenuTargets?: {
    [key: string]: FileResponse;
  };
  contextMenuTargetFm?: number;

  // Dialogs

  // Delete file dialog
  deleteFileModalOpen?: boolean;
  deleteFileModalSelected?: FileResponse[];
  deleteFileModalPromiseId?: string;
  deleteFileModalLoading?: boolean;

  // Rename file dialog
  renameFileModalOpen?: boolean;
  renameFileModalSelected?: FileResponse;
  renameFileModalPromiseId?: string;
  renameFileModalLoading?: boolean;
  renameFileModalError?: string;

  // List view
  listViewColumns: ListViewColumnSetting[];
}

export type WorkspaceAction = "locate" | "open" | "versions" | SidebarTab;

export interface WorkspaceTarget {
  action: "enter" | WorkspaceAction;
  accountId: string;
  path: string;
  id: string;
}

export const Layouts = {
  grid: "grid",
  list: "list",
  gallery: "gallery",
};

export interface FmTreeItem {
  file?: FileResponse;
  thumb?: ThumbCache;
  children?: string[];
  stale?: boolean;
}

export interface ThumbCache {
  fileId: string;
  entity?: string;
  src: string;
  expires?: string;
}

export interface FileManagerArgsBase<T> {
  index: number;
  value: T;
}

const defaultManagerValue = {
  sessionRevision: 0,
  treeRevision: 0,
  loading: false,
  showError: false,
  tree: {},
  root_meta: {},
  selected: {},
  pageSize: SessionManager.getWithFallback(UserSettings.PageSize),
  layout: SessionManager.getWithFallback(UserSettings.Layout),
  showThumb: SessionManager.getWithFallback(UserSettings.ShowThumb),
  sortBy: SessionManager.getWithFallback(UserSettings.SortBy),
  sortDirection: SessionManager.getWithFallback(UserSettings.SortDirection),
  listViewColumns: SessionManager.getWithFallback(UserSettings.ListViewColumns),
  multiSelectHovered: {},
  galleryWidth: window.matchMedia("(max-width: 600px)")?.matches
    ? 110
    : SessionManager.getWithFallback(UserSettings.GalleryWidth),
};
const initialState: [SingleManager, SingleManager] = [defaultManagerValue, defaultManagerValue];

export const fileManagerSlice = createSlice({
  name: "fileManagerSlice",
  initialState,
  reducers: {
    setGalleryWidth: (state, action: PayloadAction<FileManagerArgsBase<number>>) => {
      state[action.payload.index].galleryWidth = action.payload.value;
    },
    setListViewColumns: (state, action: PayloadAction<ListViewColumnSetting[]>) => {
      state.forEach((_fm, index) => {
        state[index].listViewColumns = action.payload;
      });
    },
    removeThumbCache: (state, action: PayloadAction<FileManagerArgsBase<string[]>>) => {
      action.payload.value.forEach((path) => {
        state[action.payload.index].tree[path].thumb = undefined;
      });
    },
    resetFileManager: (state, action: PayloadAction<number>) => {
      state[action.payload].workspaceTarget = undefined;
      state[action.payload].pagePrompt = undefined;
      state[action.payload].loading = false;
      state[action.payload].path = undefined;
      state[action.payload].previous_path = undefined;
      state[action.payload].pure_path = undefined;
      state[action.payload].pure_path_with_category = undefined;
      state[action.payload].search_params = undefined;
      state[action.payload].path_root = undefined;
      state[action.payload].path_root_with_category = undefined;
      state[action.payload].path_elements = undefined;
      state[action.payload].showError = false;
      state[action.payload].error = undefined;
      state[action.payload].list = undefined;
      state[action.payload].loadedPages = undefined;
      state[action.payload].selected = {};
      state[action.payload].contextMenuOpen = false;
      state[action.payload].deleteFileModalOpen = state[action.payload].deleteFileModalOpen ? false : undefined;
      state[action.payload].deleteFileModalSelected = undefined;
      state[action.payload].deleteFileModalPromiseId = undefined;
      state[action.payload].deleteFileModalLoading = false;
      state[action.payload].renameFileModalOpen = state[action.payload].renameFileModalOpen ? false : undefined;
    },
    setFmError: (state, action: PayloadAction<FileManagerArgsBase<any>>) => {
      const e = action.payload.value;
      state[action.payload.index].showError = !!e;
      if (e instanceof AppError) {
        state[action.payload.index].error = e.ErrorResponse();
      } else if (e instanceof Error) {
        state[action.payload.index].error = {
          msg: e.message,
          code: -1,
          data: undefined,
        };
      }
    },
    setFmLoading: (state, action: PayloadAction<FileManagerArgsBase<boolean>>) => {
      state[action.payload.index].loading = action.payload.value;
    },
    setPagePrompt: (state, action: PayloadAction<FileManagerArgsBase<SingleManager["pagePrompt"]>>) => {
      state[action.payload.index].pagePrompt = action.payload.value;
    },
    applyListResponse: (state, action: PayloadAction<FileManagerArgsBase<ListResponse>>) => {
      const { index, value } = action.payload;
      state[index].list = value;
      state[index].loadedPages = 1;
      state[index].pagePrompt = !value.files.length && value.pagination.next_token ? "more" : undefined;
    },
    appendListResponse: (state, action: PayloadAction<FileManagerArgsBase<ListResponse>>) => {
      const { index, value } = action.payload;
      const newList = [...(state[index].list?.files || []), ...value.files];
      state[index].loadedPages = (state[index].loadedPages ?? 1) + 1;
      state[index].pagePrompt = !value.files.length && value.pagination.next_token ? "more" : undefined;
      state[index].list = {
        ...value,
        files: newList,
      };
    },
    setFileList: (state, action: PayloadAction<FileManagerArgsBase<FileResponse[]>>) => {
      const fm = state[action.payload.index];
      if (fm.list) {
        fm.list.files = action.payload.value;
      }
    },
    reconcileLiveList: (
      state,
      action: PayloadAction<FileManagerArgsBase<{ list: ListResponse; pages: number; more: boolean }>>,
    ) => {
      const {
        index,
        value: { list, pages, more },
      } = action.payload;
      const fm = state[index];
      const byId = new Map(list.files.map((file) => [file.id, file]));
      // Drop obsolete thumbnail keys when a file moves out of the list.
      for (const old of fm.list?.files ?? []) {
        if (byId.get(old.id)?.path !== old.path && fm.tree[old.path]?.thumb) delete fm.tree[old.path];
      }
      // A replacement may have the same path as a deleted file. Never transfer
      // the selection or a pending menu action to that replacement.
      const selected: Record<string, FileResponse> = {};
      for (const old of Object.values(fm.selected)) {
        const file = byId.get(old.id);
        if (file) selected[file.path] = file;
      }
      fm.selected = selected;
      fm.multiSelectHovered = {};
      if (fm.contextMenuTargets) {
        const previous = new Set(fm.list?.files.map((file) => file.id));
        for (const [path, old] of Object.entries(fm.contextMenuTargets)) {
          if (!previous.has(old.id)) continue;
          const file = byId.get(old.id);
          if (!file || file.path !== path) {
            fm.contextMenuOpen = false;
            fm.contextMenuTargets = undefined;
            break;
          }
          fm.contextMenuTargets[path] = file;
        }
      }
      fm.list = list;
      fm.loadedPages = pages;
      fm.pagePrompt = more ? "more" : undefined;
      fm.error = undefined;
      fm.showError = false;
      for (const file of list.files) {
        const old = fm.tree[file.path];
        const same = old?.file?.id === file.id && old.file.primary_entity === file.primary_entity;
        fm.tree[file.path] = same ? { ...old, file } : { file };
      }
      if (fm.path && !fm.search_params) {
        fm.tree[fm.path] = {
          file: list.parent,
          children: list.files.filter((file) => file.type === FileType.folder).map((file) => file.path),
        };
      }
    },
    invalidateLiveTree: (state, action: PayloadAction<{ root?: string; revoked: boolean }>) => {
      const { root, revoked } = action.payload;
      for (const fm of state) {
        for (const path of Object.keys(fm.tree)) {
          if (
            root
              ? path === root || path.startsWith(root + "/") || path.startsWith(root + "?")
              : !/^cloudreve:\/\/(?:[^/@]+@)?share(?:[/?]|$)/.test(path)
          ) {
            // Keep personal branches expanded while reading them again.
            // Never retain an old ACL-protected branch of a share.
            const node = fm.tree[path];
            if (root || !node || (!node.children && !node.thumb)) delete fm.tree[path];
            else if (node.children) node.stale = true;
          }
        }
        if (revoked && root && fm.path_root === root) {
          fm.list = undefined;
          fm.selected = {};
          fm.contextMenuTargets = undefined;
          fm.contextMenuOpen = false;
          fm.pagePrompt = undefined;
          fm.loading = false;
          fm.showError = true;
          fm.error = { code: 404, msg: "", data: undefined };
        }
      }
    },
    appendTreeCache: (state, action: PayloadAction<FileManagerArgsBase<[FileResponse[], string | undefined]>>) => {
      const path = action.payload.value[1];
      const fm = state[action.payload.index];
      action.payload.value[0].forEach((file) => {
        const old = fm.tree[file.path]?.file;
        if (!fm.tree[file.path] || (old && (old.id !== file.id || old.primary_entity !== file.primary_entity))) {
          fm.tree[file.path] = {};
        }
        fm.tree[file.path].file = file;
      });

      if (!path) return;

      if (!fm.tree[path]) {
        fm.tree[path] = {};
      }
      fm.tree[path].children = [
        ...new Set([
          ...(fm.tree[path].stale ? [] : fm.tree[path].children ?? []),
          ...action.payload.value[0].filter((t) => t.type == FileType.folder).map((file) => file.path),
        ]),
      ];
      fm.tree[path].stale = false;
    },
    removeTreeCache: (state, action: PayloadAction<FileManagerArgsBase<string[]>>) => {
      const path = action.payload.value;
      const fm = state[action.payload.index];
      // Recursively delete children
      const deleteChildren = (p: string) => {
        if (fm.tree[p]?.children) {
          fm.tree[p].children?.forEach((c) => {
            deleteChildren(c);
            delete state[action.payload.index].tree[c];
          });
        }
      };
      path.forEach((p) => {
        deleteChildren(p);
        delete state[action.payload.index].tree[p];
        // Delete path from parent's child
        const parentPath = p.substring(0, p.lastIndexOf("/"));
        if (parentPath && state[action.payload.index].tree[parentPath]) {
          state[action.payload.index].tree[parentPath].children = state[action.payload.index].tree[
            parentPath
          ].children?.filter((pa) => pa != p);
        }
      });
    },
    setPathProps: (
      state,
      action: PayloadAction<
        FileManagerArgsBase<{
          path: string;
          path_elements: string[];
          path_root: string;
          current_fs: string;
          pure_path: string;
          pure_path_with_category: string;
          path_root_with_category: string;
          search_params?: SearchParam;
        }>
      >,
    ) => {
      if (state[action.payload.index].path != action.payload.value.path) {
        state[action.payload.index].previous_path = state[action.payload.index].path;
        state[action.payload.index].pagePrompt = undefined;
        // A new query must start at page one. Never reuse the previous
        // search cursor or expose those rows when its replacement fails.
        if (state[action.payload.index].search_params || action.payload.value.search_params) {
          state[action.payload.index].list = undefined;
        }
      }
      if (state[action.payload.index].workspaceTarget?.path !== action.payload.value.path) {
        state[action.payload.index].workspaceTarget = undefined;
      }
      state[action.payload.index].path = action.payload.value.path;
      state[action.payload.index].path_elements = action.payload.value.path_elements;
      state[action.payload.index].path_root = action.payload.value.path_root;
      state[action.payload.index].current_fs = action.payload.value.current_fs;
      state[action.payload.index].pure_path_with_category = action.payload.value.pure_path_with_category;
      state[action.payload.index].pure_path = action.payload.value.pure_path;
      state[action.payload.index].path_root_with_category = action.payload.value.path_root_with_category;
      state[action.payload.index].search_params = action.payload.value.search_params;
    },
    setLayout: (state, action: PayloadAction<FileManagerArgsBase<string>>) => {
      state[action.payload.index].layout = action.payload.value;
    },
    setShowThumb: (state, action: PayloadAction<FileManagerArgsBase<boolean>>) => {
      state[action.payload.index].showThumb = action.payload.value;
    },
    setPageSize: (state, action: PayloadAction<FileManagerArgsBase<number>>) => {
      const index = action.payload.index;
      state[index].pageSize = action.payload.value;
      if (state[index].list?.pagination.next_token) {
        // @ts-ignore
        state[index].list.pagination.next_token = undefined;
      }
    },
    setSortOption: (state, action: PayloadAction<FileManagerArgsBase<[string, string]>>) => {
      const index = action.payload.index;
      state[index].sortBy = action.payload.value[0];
      state[index].sortDirection = action.payload.value[1];
      if (state[index].list?.pagination.next_token) {
        // @ts-ignore
        state[index].list.pagination.next_token = undefined;
      }
    },
    setThumbCache: (state, action: PayloadAction<FileManagerArgsBase<[FileResponse, FileThumbResponse]>>) => {
      const index = action.payload.index;
      const { path, id, primary_entity } = action.payload.value[0];
      const thumb = action.payload.value[1];
      if (!state[index].tree[path]) {
        state[index].tree[path] = {};
      }
      state[index].tree[path].thumb = {
        fileId: id,
        entity: primary_entity,
        src: thumb?.url,
        expires: thumb?.expires,
      };
    },
    clearSessionCache: (state, action: PayloadAction<FileManagerArgsBase<any>>) => {
      const index = action.payload.index;
      state[index].sessionRevision++;
      state[index].treeRevision++;
      state[index].tree = {};
      state[index].deleteFileModalOpen = false;
      state[index].deleteFileModalPromiseId = undefined;
      state[index].deleteFileModalSelected = undefined;
      state[index].deleteFileModalLoading = false;
      state[index].pagePrompt = undefined;
      state[index].workspaceTarget = undefined;
      state[index].capacity = undefined;
    },
    invalidateRecoveryTrees: (state) => {
      for (const fm of state) {
        fm.treeRevision++;
        // A receipt contains a trash URI only. The original parent can be
        // elsewhere in the tree and may itself have been moved or renamed.
        for (const path of Object.keys(fm.tree)) {
          if (/^cloudreve:\/\/(?:[^/@]+@)?(?:my|trash)(?:[/?]|$)/.test(path)) delete fm.tree[path];
        }
      }
    },
    setWorkspaceTarget: (state, action: PayloadAction<WorkspaceTarget | undefined>) => {
      state[0].workspaceTarget = action.payload;
    },
    setFilesStarred: (state, action: PayloadAction<{ files: FileResponse[]; starred: boolean }>) => {
      const { files, starred } = action.payload;
      const idsByPath = new Map(files.map((file) => [file.path, file.id]));
      // Only patch the personal path that was submitted. A share may have the
      // same ID, and a different file may have taken the original name.
      const update = (file?: FileResponse) => {
        if (file && idsByPath.get(file.path) === file.id) file.starred = starred;
      };
      for (const fm of state) {
        fm.list?.files.forEach(update);
        update(fm.list?.parent);
        for (const { path } of files) {
          update(fm.tree[path]?.file);
          update(fm.selected[path]);
          update(fm.contextMenuTargets?.[path]);
        }
      }
    },
    setPrimaryVersion: (
      state,
      action: PayloadAction<{ file: FileResponse; version: string; size: number; updatedAt?: string }>,
    ) => {
      const { file, version, size, updatedAt } = action.payload;
      const update = (row?: FileResponse) => {
        if (row?.id !== file.id || row.path !== file.path) return;
        row.primary_entity = version;
        row.size = size;
        if (updatedAt) row.updated_at = updatedAt;
      };
      for (const fm of state) {
        fm.list?.files.forEach(update);
        update(fm.selected[file.path]);
        update(fm.contextMenuTargets?.[file.path]);
        const cached = fm.tree[file.path];
        if (cached?.file?.id === file.id) {
          update(cached.file);
          cached.thumb = undefined;
        }
      }
    },
    setCapacity: (state, action: PayloadAction<FileManagerArgsBase<CapacitySnapshot>>) => {
      const index = action.payload.index;
      state[index].capacity = action.payload.value;
    },
    setPage: (state, action: PayloadAction<FileManagerArgsBase<number>>) => {
      const s = state[action.payload.index];
      if (s.list?.pagination) {
        s.list.pagination.page = action.payload.value;
      }
    },
    addSelected: (state, action: PayloadAction<FileManagerArgsBase<FileResponse[]>>) => {
      const index = action.payload.index;
      action.payload.value.forEach((file) => {
        state[index].selected[file.path] = file;
      });
    },
    removeSelected: (state, action: PayloadAction<FileManagerArgsBase<string>>) => {
      const index = action.payload.index;
      delete state[index].selected[action.payload.value];
    },
    clearSelected: (state, action: PayloadAction<FileManagerArgsBase<any>>) => {
      const index = action.payload.index;
      state[index].selected = {};
    },
    setSelected: (state, action: PayloadAction<FileManagerArgsBase<FileResponse[]>>) => {
      const index = action.payload.index;
      state[index].selected = {};
      action.payload.value.forEach((file) => {
        state[index].selected[file.path] = file;
      });
    },
    setMultiSelectHovered: (state, action: PayloadAction<FileManagerArgsBase<[string, boolean]>>) => {
      const index = action.payload.index;
      const [path, hovered] = action.payload.value;
      if (!hovered) {
        delete state[index].multiSelectHovered[path];
      } else {
        state[index].multiSelectHovered = {};
        state[index].multiSelectHovered[path] = hovered;
      }
    },
    clearMultiSelectHovered: (state, action: PayloadAction<FileManagerArgsBase<any>>) => {
      const index = action.payload.index;
      state[index].multiSelectHovered = {};
    },
    setContextMenu: (
      state,
      action: PayloadAction<
        FileManagerArgsBase<{
          open: boolean;
          pos: { x: number; y: number };
          type: string;
          targets: { [key: string]: FileResponse } | undefined;
          fmIndex: number;
        }>
      >,
    ) => {
      const index = action.payload.index;
      const { open, pos, type, targets, fmIndex } = action.payload.value;
      state[index].contextMenuOpen = open;
      state[index].contextMenuPos = pos;
      state[index].contextMenuType = type;
      state[index].contextMenuTargets = targets;
      state[index].contextMenuTargetFm = fmIndex;
    },
    closeContextMenu: (state, action: PayloadAction<FileManagerArgsBase<any>>) => {
      const index = action.payload.index;
      state[index].contextMenuOpen = false;
    },
    setFileDeleteModal: (
      state,
      action: PayloadAction<FileManagerArgsBase<[boolean, FileResponse[] | undefined, string | undefined, boolean]>>,
    ) => {
      const index = action.payload.index;
      const [open, selected, promiseId, loading] = action.payload.value;
      state[index].deleteFileModalOpen = open;
      state[index].deleteFileModalSelected = selected;
      state[index].deleteFileModalPromiseId = promiseId;
      state[index].deleteFileModalLoading = loading;
    },
    setFileDeleteModalLoading: (state, action: PayloadAction<FileManagerArgsBase<boolean>>) => {
      const index = action.payload.index;
      state[index].deleteFileModalLoading = action.payload.value;
    },
    setRenameFileModal: (
      state,
      action: PayloadAction<
        FileManagerArgsBase<{
          open: boolean;
          selected: FileResponse | undefined;
          promiseId: string | undefined;
          loading: boolean | undefined;
          error?: string;
        }>
      >,
    ) => {
      const index = action.payload.index;
      state[index].renameFileModalOpen = action.payload.value.open;
      state[index].renameFileModalSelected = action.payload.value.selected;
      state[index].renameFileModalPromiseId = action.payload.value.promiseId;
      state[index].renameFileModalLoading = action.payload.value.loading;
      state[index].renameFileModalError = action.payload.value.error;
    },
    closeRenameFileModal: (state, action: PayloadAction<FileManagerArgsBase<any>>) => {
      const index = action.payload.index;
      state[index].renameFileModalOpen = false;
    },
    setRenameFileModalLoading: (state, action: PayloadAction<FileManagerArgsBase<boolean>>) => {
      const index = action.payload.index;
      state[index].renameFileModalLoading = action.payload.value;
    },
    setRenameFileModalError: (state, action: PayloadAction<FileManagerArgsBase<string | undefined>>) => {
      const index = action.payload.index;
      state[index].renameFileModalError = action.payload.value;
    },
    fileUpdated: (
      state,
      action: PayloadAction<
        FileManagerArgsBase<
          {
            oldPath: string;
            file: FileResponse;
            includeMetadata?: boolean;
          }[]
        >
      >,
    ) => {
      for (const fmIndex of [0, 1]) {
        const fm = state[fmIndex];
        action.payload.value.forEach((v) => {
          const file = v.file;
          const oldPath = v.oldPath;
          const pathChanged = oldPath != file.path;
          let interestFields: {
            [key: string]: any;
          } = {
            name: file.name,
            updated_at: file.updated_at,
            size: file.size,
            created_at: file.created_at,
            id: file.id,
            path: file.path,
            shared: file.shared,
            primary_entity: file.primary_entity,
          };

          if (v.includeMetadata) {
            interestFields = { ...interestFields, metadata: file.metadata };
          }

          if (fm.list) {
            const list = fm.list.files;
            const idx = list.findIndex((f) => f.path == oldPath);
            if (idx >= 0) {
              list[idx] = {
                ...list[idx],
                ...interestFields,
              };
            }
          }

          if (fm.selected[oldPath]) {
            fm.selected[file.path] = {
              ...fm.selected[oldPath],
              ...interestFields,
            };
            fm.selected[file.path].path = file.path;
            if (pathChanged) delete fm.selected[oldPath];
          }

          if (fm.contextMenuTargets?.[oldPath]) {
            fm.contextMenuTargets[file.path] = {
              ...fm.contextMenuTargets[oldPath],
              ...interestFields,
            };
            fm.contextMenuTargets[file.path].path = file.path;
            if (pathChanged) delete fm.contextMenuTargets[oldPath];
          }

          const treeCache = fm.tree[oldPath];
          if (treeCache && treeCache.file) {
            if (pathChanged) treeCache.children = [];
            treeCache.thumb = undefined;
            treeCache.file = {
              ...treeCache.file,
              ...interestFields,
            };
          }

          // A local update is applied to both managers. The other manager
          // may never have cached this path (e.g. a failed thumbnail).
          if (pathChanged && treeCache) {
            fm.tree[file.path] = treeCache;
            delete fm.tree[oldPath];
          }

          // change path from parent's child
          if (pathChanged) {
            const parentPath = oldPath.substring(0, oldPath.lastIndexOf("/"));
            if (parentPath && fm.tree[parentPath]) {
              fm.tree[parentPath].children = state[fmIndex].tree[parentPath].children?.map((pa) =>
                pa == oldPath ? file.path : pa,
              );
            }
          }
        });
      }
    },
  },
});

export default fileManagerSlice.reducer;
export const {
  removeThumbCache,
  clearMultiSelectHovered,
  setGalleryWidth,
  setListViewColumns,
  resetFileManager,
  fileUpdated,
  setRenameFileModalError,
  setRenameFileModal,
  closeRenameFileModal,
  setRenameFileModalLoading,
  removeTreeCache,
  setFileList,
  setFileDeleteModalLoading,
  setFileDeleteModal,
  closeContextMenu,
  setContextMenu,
  setMultiSelectHovered,
  setSelected,
  addSelected,
  removeSelected,
  clearSelected,
  setPage,
  setPagePrompt,
  setCapacity,
  clearSessionCache,
  invalidateRecoveryTrees,
  reconcileLiveList,
  invalidateLiveTree,
  setFilesStarred,
  setPrimaryVersion,
  setWorkspaceTarget,
  setPathProps,
  appendTreeCache,
  appendListResponse,
  applyListResponse,
  setFmError,
  setFmLoading,
  setLayout,
  setShowThumb,
  setPageSize,
  setSortOption,
  setThumbCache,
} = fileManagerSlice.actions;
