import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { getFileInfo } from "../../../api/api";
import type { FileResponse } from "../../../api/explorer";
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

  useEffect(() => {
    setDetail(undefined);
    if (!source) return;
    let active = true;
    dispatch(getFileInfo({ uri: source.path, extended: true }, true))
      .then((file) => {
        if (!active) return;
        if (file.id !== source.id || file.path !== source.path) {
          setTarget(null);
          return;
        }
        setTarget({ ...file, capability: file.capability ?? source.capability });
      })
      .catch((error) => {
        // A temporary failure still leaves the basic listing available.
        if (active && (error?.code === 403 || error?.code === 404)) setTarget(null);
      });
    return () => {
      active = false;
    };
  }, [dispatch, setTarget, source]);

  const target = detail?.selection === selection ? detail.value : source;
  return { sidebarOpen, target, setTarget, initialTab, unavailable: !!source && !target };
}
