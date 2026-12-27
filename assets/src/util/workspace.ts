import { FileResponse, Metadata } from "../api/explorer.ts";
import CrUri, { Filesystem } from "./uri.ts";

export const maxWorkspaceSelection = 100;

// Ownership alone is not enough. An owner may be browsing their public share,
// the trash or a shortcut, none of which should expose personal marks.
export function isWorkspaceFile(file: FileResponse, accountId?: string): boolean {
  if (!accountId || !file.id || !file.owned || !file.path) return false;
  const metadata = file.metadata;
  if (
    metadata &&
    (Metadata.share_redirect in metadata || Metadata.upload_session_id in metadata || Metadata.restore_uri in metadata)
  ) {
    return false;
  }
  try {
    const uri = new CrUri(file.path);
    return uri.fs() === Filesystem.my && !uri.is_root() && (!uri.id() || uri.id() === accountId);
  } catch {
    return false;
  }
}

export function canStarSelection(files: FileResponse[], accountId?: string) {
  return files.length > 0 && files.every((file) => isWorkspaceFile(file, accountId));
}

export function toggleStarValue(files: FileResponse[]) {
  // Mixed selections add the missing stars, leaving previous choices intact.
  return files.some((file) => !file.starred);
}
