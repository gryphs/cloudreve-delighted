import { useEffect, useRef, useState } from "react";
import { getFileInfo } from "../../../api/api";
import type { FileResponse } from "../../../api/explorer";
import { affects, shareRoot, useFileChanges } from "../../../hooks/useFileChanges";
import { useAppDispatch } from "../../../redux/hooks";
import SessionManager from "../../../session";

export function useLinkTarget(open: boolean | undefined, target: FileResponse | undefined, kind: "links" | "shares") {
  const dispatch = useAppDispatch();
  const [detail, setDetail] = useState<FileResponse>();
  const sequence = useRef(0);
  const pending = useRef<AbortController>();

  const read = (file: FileResponse, background: boolean) => {
    const attempt = ++sequence.current;
    const user = SessionManager.currentLoginOrNull()?.user.id;
    pending.current?.abort();
    const request = new AbortController();
    pending.current = request;
    const current = () => attempt === sequence.current && user === SessionManager.currentLoginOrNull()?.user.id;
    const live = background && user ? { accountId: user, signal: request.signal } : undefined;
    dispatch(getFileInfo({ uri: file.path, extended: true }, background, live))
      .then((response) => {
        if (current())
          setDetail(response.id === file.id && response.path === file.path ? response : fileWithoutLinks(file));
      })
      .catch((error) => {
        if (current() && (!background || [403, 404, 40044].includes(error?.code))) setDetail(fileWithoutLinks(file));
      });
  };

  useEffect(() => {
    setDetail(undefined);
    if (open && target) {
      if (kind === "shares" && target.extended_info) setDetail(target);
      else read(target, false);
    }
    return () => {
      sequence.current++;
      pending.current?.abort();
    };
  }, [open, target, kind]);

  useFileChanges((changes) => {
    if (!target || !open) return;
    const root = shareRoot(target.path);
    if (changes.some((change) => change.root === root && change.kind === "revoked")) {
      sequence.current++;
      pending.current?.abort();
      setDetail(fileWithoutLinks(target));
    } else if (affects(changes, root, kind, "files")) read(target, true);
  });
  return [detail, setDetail] as const;
}

const fileWithoutLinks = (file: FileResponse) => ({ ...file, extended_info: undefined });
