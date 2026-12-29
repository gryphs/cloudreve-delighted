import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { getFileInfo } from "../../../api/api";
import type { FileResponse } from "../../../api/explorer";
import { affects, shareRoot, useFileChanges } from "../../../hooks/useFileChanges";
import { useAppDispatch, useAppSelector } from "../../../redux/hooks";
import SessionManager from "../../../session";

// Both desktop and mobile may switch file while details or a metadata edit
// is outstanding. Bind each result to the original selection and account.
export function useSidebarTarget() {
  const dispatch = useAppDispatch();
  const sidebarOpen = useAppSelector((state) => state.globalState.sidebarOpen);
  const selected = useAppSelector((state) => state.globalState.sidebarTarget);
  const initialTab = useAppSelector((state) => state.globalState.sidebarTab);
  const accountId = SessionManager.currentLoginOrNull()?.user.id;
  const selectedBy = useMemo(() => SessionManager.currentLoginOrNull()?.user.id, [selected]);
  const source = sidebarOpen && selectedBy === accountId && selected && typeof selected !== "string" ? selected : null;
  const selection = useMemo(() => ({ source, accountId }), [source, accountId]);
  const current = useRef<typeof selection>();
  const [detail, setDetail] = useState<{ selection: typeof selection; value: FileResponse | null }>();

  useLayoutEffect(() => {
    current.current = selection;
    return () => {
      current.current = undefined;
    };
  }, [selection]);

  const setTarget = useCallback(
    (value: FileResponse | null | undefined) => {
      if (selection !== current.current || SessionManager.currentLoginOrNull()?.user.id !== selection.accountId) return;
      if (value && (!selection.source || value.id !== selection.source.id || value.path !== selection.source.path))
        return;
      setDetail({ selection, value: value ?? null });
    },
    [selection],
  );

  const [revision, setRevision] = useState(0);
  const revoked = useRef<typeof selection>();
  useFileChanges((changes) => {
    if (!source) return;
    const root = shareRoot(source.path);
    if (changes.some((change) => change.kind === "revoked" && change.root === root)) {
      revoked.current = selection;
      setTarget(null);
    } else if (affects(changes, root, "files", "shares", "links", "starred")) {
      setRevision((n) => n + 1);
    }
  });

  useEffect(() => {
    if (revoked.current === selection) return;
    if (!source) return;
    let active = true;
    const controller = new AbortController();
    const request = { uri: source.path, extended: true };
    const live = revision && accountId ? { accountId, signal: controller.signal } : undefined;
    dispatch(live ? getFileInfo(request, true, live) : getFileInfo(request, true))
      .then((file) => {
        if (!active || revoked.current === selection) return;
        if (file.id !== source.id || file.path !== source.path) {
          setTarget(null);
          return;
        }
        setTarget({ ...file, capability: file.capability ?? source.capability });
      })
      .catch((error) => {
        // A temporary failure still leaves the basic listing available.
        if (active && [403, 404, 40016, 40044, 40069, 40083].includes(error?.code)) setTarget(null);
      });
    return () => {
      active = false;
      controller.abort();
    };
  }, [dispatch, selection, setTarget, source, revision, accountId]);

  const target = revoked.current === selection ? null : detail?.selection === selection ? detail.value : source;
  return { sidebarOpen, target, setTarget, initialTab, unavailable: !!source && !target };
}
