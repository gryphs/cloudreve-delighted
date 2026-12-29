import { useEffect, useRef } from "react";
import type { FileChange } from "../session/fileEvents.ts";
import CrUri, { Filesystem } from "../util/uri.ts";

type Listener = (changes: FileChange[]) => void;
const listeners = new Set<Listener>();

export function publishFileChanges(changes: FileChange[]) {
  listeners.forEach((listener) => listener(changes));
}

// Only mounted views re-read their data. No share credentials or file
// contents go through DOM events, local storage or a cross-tab channel.
export function useFileChanges(listener: Listener) {
  const latest = useRef(listener);
  latest.current = listener;
  useEffect(() => {
    const call: Listener = (changes) => latest.current(changes);
    listeners.add(call);
    return () => {
      listeners.delete(call);
    };
  }, []);
}

export function shareRoot(path?: string) {
  if (!path) return;
  try {
    const uri = new CrUri(path);
    if (uri.fs() === Filesystem.share) return uri.base();
  } catch {
    // Invalid paths are handled by ordinary navigation.
  }
}

export function affects(changes: FileChange[], root: string | undefined, ...kinds: FileChange["kind"][]) {
  return changes.some((change) => change.root === root && (change.kind === "resync" || kinds.includes(change.kind)));
}
