import { useEffect, useRef, useSyncExternalStore } from "react";
import { getFileEventTicket } from "../api/fileEvents.ts";
import { ApiPrefix } from "../api/request.ts";
import { useAppDispatch, useAppSelector } from "../redux/hooks.ts";
import { ConfigLoadState } from "../redux/siteConfigSlice.ts";
import { handleFileChanges, stopLiveReads } from "../redux/thunks/liveFiles.ts";
import { activeViewer, checkViewer } from "../redux/thunks/liveViewer.ts";
import SessionManager from "../session";
import { FileEventConnection } from "../session/fileEvents.ts";
import { publishFileChanges, shareRoot } from "./useFileChanges.ts";

export function useFileEvents() {
  const dispatch = useAppDispatch();
  const login = useSyncExternalStore(SessionManager.subscribe, SessionManager.currentLoginOrNull);
  const enabled = useAppSelector(
    ({ siteConfig: { basic } }) =>
      basic.loaded === ConfigLoadState.Loaded && basic.config.file_event_ws && basic.config.user?.id === login?.user.id,
  );
  const main = useAppSelector((s) =>
    s.fileManager[0].list && !s.fileManager[0].showError ? shareRoot(s.fileManager[0].path_root) : undefined,
  );
  const picker = useAppSelector((s) =>
    s.fileManager[1].list && !s.fileManager[1].showError ? shareRoot(s.fileManager[1].path_root) : undefined,
  );
  const viewer = useAppSelector((s) => shareRoot(activeViewer(s.globalState)?.file.path));
  const connection = useRef<FileEventConnection>();

  useEffect(() => {
    if (!enabled || !login || login.signedOut) return;
    const client = new FileEventConnection(
      (signal) => dispatch(getFileEventTicket(login.user.id, signal)),
      (changes) => {
        if (login !== SessionManager.currentLoginOrNull()) return;
        dispatch(handleFileChanges(changes));
        dispatch(checkViewer(changes));
        publishFileChanges(changes);
      },
      ApiPrefix + "/file/events/ws",
    );
    connection.current = client;
    client.start();
    return () => {
      client.stop();
      stopLiveReads();
      connection.current = undefined;
    };
  }, [enabled, login, dispatch]);

  useEffect(() => {
    connection.current?.setRoots([main, picker, viewer].filter((root): root is string => !!root));
  }, [main, picker, viewer, enabled, login]);
}
