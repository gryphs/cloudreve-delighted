import { getFileList } from "../../api/api.ts";
import { FileType, ListResponse } from "../../api/explorer.ts";
import { AppError, defaultOpts, send } from "../../api/request.ts";
import type { SiteConfig } from "../../api/site.ts";
import { getWorkspaceItem } from "../../api/workspace.ts";
import { affects, publishFileChanges, shareRoot } from "../../hooks/useFileChanges.ts";
import SessionManager from "../../session";
import type { FileChange } from "../../session/fileEvents.ts";
import CrUri, { Filesystem } from "../../util/uri.ts";
import { invalidateLiveTree, reconcileLiveList, setFmError, SingleManager } from "../fileManagerSlice.ts";
import { increasePinedGeneration } from "../globalStateSlice.ts";
import type { AppThunk } from "../store.ts";
import {
  applyListView,
  cancelNavigation,
  cancelTreeReads,
  listRequest,
  localViewFor,
  navigateToPath,
  navigationPending,
  navigationRequest,
  sortListing,
  updateUserCapacity,
} from "./filemanager.ts";
import { refreshShareInfo } from "./share.ts";

const missing = (e: unknown) => e instanceof AppError && [403, 404, 409, 40016, 40044, 40078].includes(e.code);

function relocate(fm: SingleManager, accountId: string, signal: AbortSignal): AppThunk<Promise<string | undefined>> {
  return async (dispatch) => {
    const uri = new CrUri(fm.path!);
    if (uri.is_root()) return;
    const id = fm.list?.parent?.id;
    if (id && fm.current_fs === Filesystem.my && (!uri.id() || uri.id() === accountId)) {
      try {
        const current = await dispatch(getWorkspaceItem(id, signal, accountId));
        if (current.id === id && current.type === FileType.folder) {
          const next = new CrUri(current.path);
          if (next.fs() === Filesystem.my) {
            next.setUsername("");
            return next.toString() + (fm.path!.includes("?") ? fm.path!.slice(fm.path!.indexOf("?")) : "");
          }
        }
      } catch (e) {
        if (!missing(e)) throw e;
      }
    }
    // An entire subtree may have disappeared together. Probe ancestors
    // without recording an open. Bound requests even for very deep paths.
    let parent = uri.pure_uri().parent();
    for (let tries = 0; !signal.aborted; tries++) {
      if (parent.is_root() && fm.current_fs !== Filesystem.share) return parent.toString();
      try {
        await dispatch(getFileList({ uri: parent.toString(), page_size: 1 }, true, { accountId, signal }));
        return parent.toString();
      } catch (e) {
        if (!missing(e)) throw e;
        if (parent.is_root()) return;
        parent = tries < 3 ? parent.parent() : new CrUri(uri.base());
      }
    }
  };
}

// A background read must not start a navigation, close a dialog, record an
// open, run a viewer query or consume a user's explicit "more" prompt.
export function refreshLiveList(index: number, signal: AbortSignal): AppThunk<Promise<void>> {
  return async (dispatch, getState) => {
    const initial = getState().fileManager[index];
    const accountId = SessionManager.currentLoginOrNull()?.user.id;
    if (!initial.path || !accountId) return;
    const navigation = navigationRequest(index);
    const current = () => {
      const fm = getState().fileManager[index];
      return (
        !signal.aborted &&
        navigation === navigationRequest(index) &&
        fm.path === initial.path &&
        fm.sessionRevision === initial.sessionRevision &&
        SessionManager.currentLoginOrNull()?.user.id === accountId
      );
    };
    const pending = navigationPending(index);
    if (pending) await pending;
    const fm = getState().fileManager[index];
    if (!current() || !fm.list || fm.loading || fm.showError || fm.workspaceTarget) return;
    const active = () => {
      if (!current()) return false;
      if (fm.list === getState().fileManager[index].list) return true;
      // A local optimistic edit was applied during this read. Re-read once
      // so the remote change is not lost along with the outdated response.
      const read = reads.get(index);
      if (read?.controller.signal === signal) read.dirty = true;
      return false;
    };
    const read = (page?: number, token?: string) =>
      dispatch(getFileList(listRequest(fm, page, token), true, { accountId, signal }));
    const move = async () => {
      const next = await dispatch(relocate(fm, accountId, signal));
      if (next && next !== fm.path && active()) dispatch(navigateToPath(index, next));
      return !!next;
    };

    try {
      const previous = fm.list;
      const cursor = previous.pagination.is_cursor || previous.pagination.next_token || (fm.loadedPages ?? 1) > 1;
      let list = await read(cursor ? 0 : previous.pagination.page);
      if (!active()) return;
      if (previous.parent?.id && list.parent?.id && previous.parent.id !== list.parent.id) {
        await move();
        return;
      }
      const { total_items, page_size, page } = list.pagination;
      if (total_items !== undefined && page_size > 0) {
        const last = Math.max(0, Math.ceil(total_items / page_size) - 1);
        if (page > last) {
          list = await read(last);
          if (!active()) return;
        }
      }
      // Cursor tokens encode the old sort boundary. Replay only the range
      // already loaded, building an atomic replacement from fresh tokens.
      let pages = 1;
      const files = [...list.files];
      const seen = new Set<string>();
      while (pages < (fm.loadedPages ?? 1) && list.pagination.next_token && list.files.length) {
        const token = list.pagination.next_token;
        if (seen.has(token)) break;
        seen.add(token);
        const next = await read(0, token);
        if (!active() || next.parent?.id !== list.parent?.id) return;
        list = next;
        files.push(...list.files);
        pages++;
      }
      const more = !list.files.length && !!list.pagination.next_token;
      const result: ListResponse = { ...list, files: [...new Map(files.map((file) => [file.id, file])).values()] };
      sortListing(fm, result);
      applyListView(dispatch, index, result, localViewFor(fm));
      dispatch(reconcileLiveList({ index, value: { list: result, pages, more } }));
    } catch (e) {
      if (!active()) return;
      if (missing(e) && (await move())) return;
      if (!active()) return;
      if (
        fm.current_fs === Filesystem.share &&
        fm.path_root &&
        e instanceof AppError &&
        (missing(e) || [40069, 40083, 40088].includes(e.code))
      ) {
        // HTTP fallback can detect a revoked share without a live socket.
        const revoked: FileChange[] = [{ kind: "revoked", root: fm.path_root }];
        dispatch(handleFileChanges(revoked));
        publishFileChanges(revoked);
        dispatch(setFmError({ index, value: e }));
      } else if (!missing(e)) {
        throw e;
      }
    }
  };
}

interface PendingRead {
  path: string;
  session: number;
  controller: AbortController;
  dirty: boolean;
}
const reads = new Map<number, PendingRead>();

export function stopLiveReads() {
  for (const read of reads.values()) read.controller.abort();
  reads.clear();
}

function queueLiveList(index: number): AppThunk {
  return async (dispatch, getState) => {
    const { path, sessionRevision } = getState().fileManager[index];
    if (!path) return;
    const previous = reads.get(index);
    if (previous?.path === path && previous.session === sessionRevision) {
      previous.dirty = true;
      return;
    }
    previous?.controller.abort();
    const read = { path, session: sessionRevision, controller: new AbortController(), dirty: false };
    reads.set(index, read);
    let retries = 0;
    try {
      do {
        read.dirty = false;
        try {
          await dispatch(refreshLiveList(index, read.controller.signal));
          retries = 0;
        } catch {
          // A transient API failure can coincide with a healthy WebSocket.
          if (read.controller.signal.aborted || ++retries > 2) break;
          await new Promise((resolve) => setTimeout(resolve, 1000 * retries));
          read.dirty = true;
        }
      } while (
        read.dirty &&
        reads.get(index) === read &&
        getState().fileManager[index].path === path &&
        getState().fileManager[index].sessionRevision === sessionRevision
      );
    } finally {
      if (reads.get(index) === read) reads.delete(index);
    }
  };
}

function refreshPins(): AppThunk {
  return async (dispatch) => {
    const login = SessionManager.currentLoginOrNull();
    if (!login) return;
    try {
      const { user } = await dispatch(
        send<SiteConfig>(
          "/site/config/basic",
          { method: "GET" },
          {
            ...defaultOpts,
            accountId: login.user.id,
            background: true,
            bypassSnackbar: () => true,
          },
        ),
      );
      if (
        login === SessionManager.currentLoginOrNull() &&
        user?.id === login.user.id &&
        JSON.stringify(login.user.pined) !== JSON.stringify(user.pined)
      ) {
        SessionManager.updateUserIfExist({ ...login.user, pined: user.pined });
        dispatch(increasePinedGeneration());
      }
    } catch {
      // Keep the last known pins until a subsequent change or reconnect.
    }
  };
}

export function handleFileChanges(changes: FileChange[]): AppThunk {
  return (dispatch, getState) => {
    const { fileManager } = getState();
    const roots = new Set(changes.map((change) => change.root));
    for (const root of roots) {
      const revoked = changes.some((change) => change.root === root && change.kind === "revoked");
      if (revoked || affects(changes, root, "files", "shares", "received")) {
        cancelTreeReads(root);
        dispatch(invalidateLiveTree({ root, revoked }));
      }
      if (root && (revoked || affects(changes, root, "shares", "files"))) {
        dispatch(refreshShareInfo(root, revoked));
      }
      fileManager.forEach((fm, index) => {
        if (!fm.path || shareRoot(fm.path) !== root) return;
        if (revoked) {
          cancelNavigation(index);
          reads.get(index)?.controller.abort();
          reads.delete(index);
        } else if (
          affects(changes, root, "files", "starred", "shares") ||
          (fm.current_fs === Filesystem.shared_with_me && affects(changes, root, "received"))
        ) {
          dispatch(queueLiveList(index));
        }
      });
    }
    if (affects(changes, undefined, "storage")) dispatch(updateUserCapacity(0, false, true));
    if (affects(changes, undefined, "pins")) dispatch(refreshPins());
  };
}
