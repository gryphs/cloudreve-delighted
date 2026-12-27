import i18next from "i18next";
import { enqueueSnackbar } from "notistack";
import { getFileEntityUrl, getFileInfo, sendCreateViewerSession, sendUpdateFile } from "../../api/api.ts";
import { FileResponse, FileType, Metadata, Viewer, ViewerAction, ViewerType } from "../../api/explorer.ts";
import { AppError, Code } from "../../api/request.ts";
import { DefaultCloseAction } from "../../component/Common/Snackbar/snackbar.tsx";
import { canUpdate, getActionOpt } from "../../component/FileManager/ContextMenu/useActionDisplayOpt.ts";
import { FileManagerIndex } from "../../component/FileManager/FileManager.tsx";
import SessionManager, { UserSettings } from "../../session";
import { isTrueVal } from "../../session/utils.ts";
import { dataUrlToBytes, fileExtension, fileNameNoExt, getFileLinkedUri, sizeToString } from "../../util";
import { base64Encode } from "../../util/base64.ts";
import CrUri, { CrUriPrefix } from "../../util/uri.ts";
import { closeContextMenu, ContextMenuTypes, setFileList, setPrimaryVersion } from "../fileManagerSlice.ts";
import {
  closeImageEditor,
  EditorSession,
  setArchiveViewer,
  setCodeViewer,
  setCustomViewer,
  setDrawIOViewer,
  setEpubViewer,
  setExcalidrawViewer,
  setImageEditor,
  setImageViewer,
  setMarkdownViewer,
  setModelViewer,
  setMusicPlayer,
  setPdfViewer,
  setPhotopeaViewer,
  setSearchPopup,
  setSidebar,
  setVideoViewer,
  setViewerSelector,
  setWopiViewer,
} from "../globalStateSlice.ts";
import { Viewers, ViewersByID } from "../siteConfigSlice.ts";
import { AppThunk, RootState } from "../store.ts";
import { askSaveAs, askStaleVersionAction } from "./dialog.ts";
import { longRunningTaskWithSnackbar, refreshSingleFileSymbolicLinks, validateFileNamePure } from "./file.ts";
import { uploadRawFile } from "./filemanager.ts";
import { recordWorkspaceOpen } from "./workspace.ts";

export interface ExpandedViewerSetting {
  [key: string]: Viewer[];
}

export const builtInViewers = {
  image: "image",
  photopea: "photopea",
  monaco: "monaco",
  drawio: "drawio",
  markdown: "markdown",
  video: "video",
  pdf: "pdf",
  epub: "epub",
  music: "music",
  excalidraw: "excalidraw",
  archive: "archive",
  model3d: "model3d",
};

export function openViewers(
  index: number,
  file: FileResponse,
  size?: number,
  preferredVersion?: string,
  ignorePreference?: boolean,
): AppThunk {
  return async (dispatch, getState) => {
    dispatch(closeContextMenu({ index, value: undefined }));
    const {
      siteConfig: { explorer },
    } = getState();

    const ext = fileExtension(file.name) ?? "";
    const entitySize = size ?? file.size;

    // Try user preference
    const userPreference = SessionManager.get(UserSettings.OpenWithPrefix + ext);
    if (!ignorePreference && userPreference && ViewersByID[userPreference]) {
      dispatch(openViewer(file, ViewersByID[userPreference], entitySize, preferredVersion));
      return;
    }

    const viewerOptions = Viewers[ext];

    if (!ignorePreference && viewerOptions?.length === 1) {
      dispatch(openViewer(file, viewerOptions[0], entitySize, preferredVersion));
      return;
    }

    const globalDefaultViewer = explorer?.config?.default_viewer_mapping?.[ext];
    if (!ignorePreference && globalDefaultViewer && ViewersByID[globalDefaultViewer]) {
      dispatch(openViewer(file, ViewersByID[globalDefaultViewer], entitySize, preferredVersion));
      return;
    }

    // open viewer selection dialog
    dispatch(
      setViewerSelector({
        open: true,
        file,
        entitySize,
        viewers: viewerOptions,
        version: preferredVersion,
      }),
    );
  };
}

let opening = 0;
const beginEditor = (state: RootState): EditorSession => ({
  id: ++opening,
  accountId: SessionManager.currentLoginOrNull()?.user.id ?? null,
  revision: state.fileManager[FileManagerIndex.main].sessionRevision,
});
const sameSession = (source: EditorSession, state: RootState) =>
  source.accountId === (SessionManager.currentLoginOrNull()?.user.id ?? null) &&
  source.revision === state.fileManager[FileManagerIndex.main].sessionRevision;

export function openViewer(
  file: FileResponse,
  viewer: Viewer,
  size: number,
  preferredVersion?: string,
  forceNotOpenInNew?: boolean,
): AppThunk {
  return async (dispatch, getState) => {
    if (
      !forceNotOpenInNew &&
      viewer.type != ViewerType.custom &&
      isTrueVal(viewer.props?.openInNew ?? "") &&
      // The new tab can only resolve files in its initial directory listing.
      getState().fileManager[FileManagerIndex.main].list?.files.some((f) => f.id === file.id)
    ) {
      const currentUrl = new URL(window.location.href);
      currentUrl.searchParams.set("viewer", viewer.id ?? "");
      currentUrl.searchParams.set("version", preferredVersion ?? "");
      currentUrl.searchParams.set("open", file.id ?? "");
      currentUrl.searchParams.set("size", size.toString());
      window.open(currentUrl.toString(), "_blank");
      return;
    }

    // Warning for large file
    if (viewer.max_size && size > viewer.max_size) {
      enqueueSnackbar({
        message: i18next.t("fileManager.viewerFileSizeWarning", {
          file_size: sizeToString(size),
          max: sizeToString(viewer.max_size),
          app: i18next.t(viewer.display_name),
        }),
        variant: "warning",
        action: DefaultCloseAction,
      });
    }

    const isSharedFile = file.metadata?.[Metadata.share_redirect] ?? false;
    const originalFileId = file.id;
    const editSession = beginEditor(getState());
    const current = () => opening === editSession.id && sameSession(editSession, getState());

    if (isSharedFile) {
      file = await dispatch(refreshSingleFileSymbolicLinks(file));
      if (!current()) return;
    }

    if (viewer.type == ViewerType.builtin) {
      if (isSharedFile) {
        // A shortcut and its destination have different IDs. Read and save
        // the same resolved object, even if a link was renamed or refreshed.
        file = await dispatch(getFileInfo({ uri: getFileLinkedUri(file) }));
        if (!current() || !file.id || file.type !== FileType.file || file.metadata?.[Metadata.share_redirect]) return;
      }
      const primaryEntity = file.primary_entity;
      switch (viewer.id) {
        case builtInViewers.image: {
          // open image viewer
          const fm = getState().fileManager[FileManagerIndex.main];
          const fileIndex = fm.list?.files?.findIndex((f) => f.id == originalFileId) ?? -1;
          dispatch(setSearchPopup(false));
          dispatch(
            setImageViewer({
              open: true,
              editSession,
              index: fileIndex,
              file,
              exts: viewer.exts,
              version: preferredVersion,
            }),
          );
          break;
        }
        case builtInViewers.photopea:
          dispatch(
            setPhotopeaViewer({
              open: true,
              editSession,
              file,
              version: preferredVersion ?? primaryEntity,
            }),
          );
          break;
        case builtInViewers.monaco:
          dispatch(
            setCodeViewer({
              open: true,
              editSession,
              file,
              version: preferredVersion ?? primaryEntity,
            }),
          );
          break;
        case builtInViewers.drawio:
          dispatch(
            setDrawIOViewer({
              open: true,
              editSession,
              file,
              version: preferredVersion,
              host: viewer.props?.host,
            }),
          );
          break;
        case builtInViewers.markdown:
          dispatch(
            setMarkdownViewer({
              open: true,
              editSession,
              file,
              version: preferredVersion ?? primaryEntity,
            }),
          );
          break;
        case builtInViewers.excalidraw:
          dispatch(
            setExcalidrawViewer({
              open: true,
              editSession,
              file,
              version: preferredVersion ?? primaryEntity,
            }),
          );
          break;
        case builtInViewers.video:
          dispatch(
            setVideoViewer({
              open: true,
              file,
              version: preferredVersion,
            }),
          );
          break;
        case builtInViewers.pdf:
          dispatch(
            setPdfViewer({
              open: true,
              file,
              version: preferredVersion,
            }),
          );
          break;
        case builtInViewers.epub:
          dispatch(
            setEpubViewer({
              open: true,
              file,
              version: preferredVersion,
            }),
          );
          break;
        case builtInViewers.model3d:
          dispatch(
            setModelViewer({
              open: true,
              file,
              version: preferredVersion,
            }),
          );
          break;
        case builtInViewers.archive:
          dispatch(
            setArchiveViewer({
              open: true,
              file,
              version: preferredVersion,
            }),
          );
          break;
        case builtInViewers.music: {
          const fm = getState().fileManager[FileManagerIndex.main];
          let fileIndex = -1;
          let files: FileResponse[] = [];
          if (preferredVersion || !fm.list?.files.some((f) => f.id === originalFileId)) {
            fileIndex = 0;
            files = [file];
          } else {
            fm.list?.files?.forEach((f) => {
              if (f.id == originalFileId) {
                fileIndex = files.length;
                f = { ...file };
              }

              if (viewer.exts.indexOf(fileExtension(f.name) ?? "") > -1) {
                files.push(f);
              }
            });
          }
          if (fileIndex >= 0) {
            dispatch(
              setMusicPlayer({
                files: files,
                startIndex: fileIndex,
                version: preferredVersion,
              }),
            );
          }
          break;
        }
        default:
          return;
      }
      if (!isSharedFile) dispatch(recordWorkspaceOpen(file));
    } else if (viewer.type == ViewerType.wopi) {
      return dispatch(openWopiViewer(file, viewer, preferredVersion));
    } else if (viewer.type == ViewerType.custom) {
      return dispatch(openCustomViewer(file, viewer, preferredVersion));
    }
  };
}

export function openCustomViewer(file: FileResponse, viewer: Viewer, preferredVersion?: string): AppThunk {
  return async (dispatch, getState) => {
    const entityUrl = await longRunningTaskWithSnackbar(
      dispatch(
        getFileEntityUrl({
          uris: [getFileLinkedUri(file)],
          entity: preferredVersion,
          use_primary_site_url: true,
        }),
      ),
      "fileManager.preparingOpenFile",
    );

    const currentUser = SessionManager.currentUser();

    // Mirrors the fallback in useGeneratedTheme (App.tsx): explicit user
    // preference wins, otherwise fall back to the OS/browser preference.
    const darkModePreference = getState().globalState.darkMode;
    const isDarkMode =
      darkModePreference === undefined
        ? window.matchMedia?.("(prefers-color-scheme: dark)").matches
        : darkModePreference;

    const vars: { [key: string]: string } = {
      src: encodeURIComponent(entityUrl.urls[0].url),
      src_raw: entityUrl.urls[0].url,
      src_raw_base64: base64Encode(entityUrl.urls[0].url),
      name: encodeURIComponent(file.name),
      version: preferredVersion ? preferredVersion : "",
      id: file.id,
      user_id: currentUser?.id ?? "",
      user_display_name: encodeURIComponent(currentUser?.nickname ?? ""),
      theme: isDarkMode ? "dark" : "light",
      dark: isDarkMode ? "1" : "0",
    };

    // replace variables in viewer.url
    let url = viewer.url;
    if (!url) {
      console.error("Viewer URL not set");
      return;
    }
    for (const key in vars) {
      url = url.replace(`{$${key}}`, vars[key]);
    }

    // if url matches custom scheme pattern like nplayer://xxx, use window.location.assign
    if (/^(?!https?:\/\/)[a-zA-Z0-9]+:\/\//.test(url)) {
      window.location.assign(url);
      dispatch(recordWorkspaceOpen(file));
      return;
    }

    if (isTrueVal(viewer.props?.openInNew ?? "")) {
      if (window.open(url)) dispatch(recordWorkspaceOpen(file));
      return;
    }

    // open viewer
    dispatch(setCustomViewer({ open: true, url, file, version: preferredVersion }));
    dispatch(recordWorkspaceOpen(file));
  };
}

export function openWopiViewer(file: FileResponse, viewer: Viewer, preferredVersion?: string): AppThunk {
  return async (dispatch, _getState) => {
    const displayOpt = getActionOpt([file], Viewers, ContextMenuTypes.file);
    const action = !preferredVersion && canUpdate(displayOpt) ? ViewerAction.edit : ViewerAction.view;

    const viewerSession = await longRunningTaskWithSnackbar(
      dispatch(
        sendCreateViewerSession({
          uri: getFileLinkedUri(file),
          viewer_id: viewer.id,
          preferred_action: action,
          version: preferredVersion,
        }),
      ),
      "fileManager.preparingOpenFile",
    );

    if (!viewerSession.wopi_src) {
      return;
    }
    dispatch(
      setWopiViewer({
        open: true,
        src: viewerSession.wopi_src,
        session: viewerSession.session,
        file: file,
        version: preferredVersion,
      }),
    );
    dispatch(recordWorkspaceOpen(file));
  };
}

export function onImageViewerIndexChange(file: FileResponse): AppThunk {
  return async (dispatch, getState) => {
    const {
      globalState: { sidebarOpen },
    } = getState();
    if (sidebarOpen) {
      dispatch(
        setSidebar({
          open: true,
          target: file,
        }),
      );
    }
  };
}

export function switchToImageEditor(file: FileResponse, version?: string): AppThunk {
  return async (dispatch, getState) => {
    const {
      globalState: { imageViewer },
    } = getState();
    if (!imageViewer?.open || !imageViewer.editSession || !sameSession(imageViewer.editSession, getState())) {
      return;
    }

    const editSession = beginEditor(getState());
    const isSharedFile = file.metadata?.[Metadata.share_redirect] ?? false;
    if (isSharedFile) {
      file = await dispatch(getFileInfo({ uri: getFileLinkedUri(file) }));
      if (
        opening !== editSession.id ||
        getState().globalState.imageViewer !== imageViewer ||
        !sameSession(editSession, getState())
      )
        return;
    }
    if (!file.id || file.type !== FileType.file || file.metadata?.[Metadata.share_redirect]) return;

    dispatch(
      setImageViewer({
        ...imageViewer,
        open: false,
      }),
    );

    dispatch(
      setImageEditor({
        open: true,
        editSession,
        file,
        version: version ?? file.primary_entity,
      }),
    );
  };
}

export function switchToImageViewer(): AppThunk {
  return async (dispatch, getState) => {
    const {
      globalState: { imageViewer },
    } = getState();
    dispatch(closeImageEditor());
    if (imageViewer) {
      dispatch(setImageViewer({ ...imageViewer, open: true }));
    }
  };
}

type Editor = "imageEditor" | "photopeaViewer" | "codeViewer" | "drawIOViewer" | "excalidrawViewer" | "markdownViewer";
type Content = string | ArrayBuffer | Uint8Array;
const saving = new WeakSet<EditorSession>();

// All editors use the same guarded write. In particular, accepting Overwrite
// drops the previous version, never the ID or account of the original file.
function saveDocument(
  kind: Editor,
  file: FileResponse,
  data: Content,
  version?: string,
  saveAs?: boolean | string,
): AppThunk<Promise<FileResponse | undefined>> {
  return async (dispatch, getState) => {
    const source = getState().globalState[kind];
    const session = source?.editSession;
    if (
      !source?.open ||
      !session ||
      !sameSession(session, getState()) ||
      source.file !== file ||
      !file.id ||
      file.metadata?.[Metadata.share_redirect] ||
      saving.has(session) ||
      (kind === "drawIOViewer" && source.version)
    )
      return;

    const current = () => sameSession(session, getState()) && getState().globalState[kind] === source;
    let previous = source.version ?? file.primary_entity;
    if (version && version !== previous) return;

    const choose = async (conflict?: string) => {
      const name = conflict ? new CrUri(conflict).elements().pop() : file.name;
      const selection = await dispatch(askSaveAs(name ?? file.name, conflict));
      if (!current() || validateFileNamePure(selection.name, [])) return;
      return new CrUri(selection.uri).join(selection.name).toString();
    };

    saving.add(session);
    try {
      let destination = typeof saveAs === "string" ? saveAs : undefined;
      if (saveAs === true) {
        destination = await choose();
        if (!destination) return;
      }
      while (current()) {
        const request = destination
          ? { uri: destination, create_only: true }
          : { uri: file.path, file_id: file.id, ...(previous && { previous }) };
        let saved: FileResponse;
        try {
          saved = await dispatch(sendUpdateFile(request, data, session.accountId));
        } catch (error) {
          if (!current() || !(error instanceof AppError)) return;
          if (destination) {
            if (error.code !== Code.AlreadyExists) return;
            destination = await choose(destination);
            if (!destination) return;
            continue;
          }
          const replaced = error.code === Code.FileIdentityConflict;
          if (!replaced && error.code !== Code.StaleVersion) return;
          const answer = await dispatch(askStaleVersionAction(file.path, replaced));
          if (answer.saveAs) destination = answer.saveAs;
          else if (!replaced && answer.overwrite) previous = undefined;
          else return;
          continue;
        }

        if (!current() || !saved?.id || (!destination && saved.id !== file.id)) return;
        // The name may already be occupied by another row by the time the
        // response arrives. Match both ID and path before changing the list.
        if (saved.primary_entity) {
          dispatch(
            setPrimaryVersion({
              file: saved,
              version: saved.primary_entity,
              size: saved.size,
              updatedAt: saved.updated_at,
            }),
          );
        }
        if (destination) {
          const index = FileManagerIndex.main;
          const fm = getState().fileManager[index];
          const files = fm.list?.files;
          if (
            files &&
            !fm.search_params &&
            fm.pure_path === new CrUri(saved.path).parent().toString() &&
            !files.some((row) => row.path === saved.path)
          ) {
            dispatch(setFileList({ index, value: [...files, saved] }));
          }
        }
        if (!current()) return;
        const next = { ...source, file: saved, version: saved.primary_entity };
        switch (kind) {
          case "codeViewer":
            dispatch(setCodeViewer(next));
            break;
          case "markdownViewer":
            dispatch(setMarkdownViewer(next));
            break;
          case "excalidrawViewer":
            dispatch(setExcalidrawViewer(next));
            break;
          case "photopeaViewer":
            dispatch(setPhotopeaViewer(next));
            break;
          case "drawIOViewer":
            dispatch(setDrawIOViewer({ ...next, version: undefined }));
            break;
          case "imageEditor": {
            const viewer = getState().globalState.imageViewer;
            if (viewer && !destination) dispatch(setImageViewer({ ...viewer, file: saved, version: undefined }));
            dispatch(switchToImageViewer());
            break;
          }
        }
        if (kind !== "drawIOViewer") {
          enqueueSnackbar({
            message: i18next.t("fileManager.fileSaved"),
            variant: "success",
            action: DefaultCloseAction,
          });
        }
        return saved;
      }
    } catch {
      // Cancelling a dialog leaves the original editor and dirty draft intact.
      return;
    } finally {
      saving.delete(session);
    }
  };
}

export function saveImage(
  name: string,
  data: string,
  file: FileResponse,
  version?: string,
): AppThunk<Promise<boolean>> {
  return async (dispatch) => {
    const error = validateFileNamePure(name, []);
    if (error) {
      enqueueSnackbar({ message: error, variant: "error", action: DefaultCloseAction });
      return false;
    }
    const destination = name !== file.name ? new CrUri(file.path).parent().join(name).toString() : undefined;
    return !!(await dispatch(saveDocument("imageEditor", file, await dataUrlToBytes(data), version, destination)));
  };
}

export function savePhotopea(data: ArrayBuffer, file: FileResponse, version?: string, saveAsNew?: boolean) {
  return saveDocument("photopeaViewer", file, data, version, saveAsNew);
}

export function saveDrawIO(data: string, file: FileResponse, saveAsNew?: boolean) {
  return saveDocument("drawIOViewer", file, data, undefined, saveAsNew);
}

function textSave(kind: "codeViewer" | "excalidrawViewer" | "markdownViewer") {
  return (data: string, file: FileResponse, version?: string, saveAsNew?: boolean): AppThunk<Promise<boolean>> =>
    async (dispatch) =>
      !!(await dispatch(saveDocument(kind, file, data, version, saveAsNew)));
}

export const saveCode = textSave("codeViewer");
export const saveExcalidraw = textSave("excalidrawViewer");
export const saveMarkdown = textSave("markdownViewer");

const subtitleSuffix = ["ass", "srt", "vrr"];
export function findSubtitleOptions(): AppThunk<FileResponse[]> {
  return (_dispatch, getState): FileResponse[] => {
    const {
      globalState: { videoViewer },
      fileManager,
    } = getState();
    if (!videoViewer || !videoViewer.file) {
      return [];
    }

    const fm = fileManager[FileManagerIndex.main];

    const fileNameMatch = fileNameNoExt(videoViewer.file.name) + ".";
    const options = fm.list?.files
      .filter((f) => {
        return subtitleSuffix.indexOf(fileExtension(f.name) ?? "") !== -1;
      })
      .sort((a, b) => {
        return a.name.startsWith(fileNameMatch) && !b.name.startsWith(fileNameMatch) ? -1 : 0;
      });

    return options ?? [];
  };
}

const BROKEN_IMG_URI =
  "data:image/svg+xml;charset=utf-8," +
  encodeURIComponent(/* xml */ `
    <svg id="imgLoadError" xmlns="http://www.w3.org/2000/svg" width="100" height="100">
      <rect x="0" y="0" width="100" height="100" fill="none" stroke="red" stroke-width="4" stroke-dasharray="4" />
      <text x="50" y="55" text-anchor="middle" font-size="20" fill="red">⚠️</text>
    </svg>
`);

export function markdownImagePreviewHandler(imageSource: string, mdFileUri: string): AppThunk<Promise<string>> {
  return async (dispatch) => {
    // For URl, return the image source
    if (imageSource.startsWith("http://") || imageSource.startsWith("https://")) {
      return imageSource;
    }

    let uri = new CrUri(mdFileUri)?.parent();
    if (imageSource.startsWith(CrUriPrefix)) {
      uri = new CrUri(imageSource);
    } else if (uri) {
      uri = uri.join_raw(imageSource);
    } else {
      return imageSource;
    }

    try {
      const file = await dispatch(getFileInfo({ uri: uri.toString() }, true));
      const fileUrl = await dispatch(getFileEntityUrl({ uris: [getFileLinkedUri(file)] }));
      return fileUrl.urls[0].url;
    } catch (e) {
      return BROKEN_IMG_URI;
    }
  };
}

export function markdownImageAutocompleteSuggestions(): AppThunk<string[] | null> {
  return (_dispatch, getState) => {
    const files = getState().fileManager[FileManagerIndex.main]?.list?.files;
    if (!files) {
      return null;
    }

    const suggestions = files.filter((f) => {
      const ext = fileExtension(f.name);
      return ViewersByID[builtInViewers.image]?.exts.indexOf(ext ?? "") !== -1;
    });

    return suggestions.map((f) => f.name);
  };
}

export function uploadMarkdownImage(file: File): AppThunk<Promise<string>> {
  return async (dispatch) => {
    const task = await dispatch(uploadRawFile(file));
    return task.name;
  };
}
