import type { DeleteOption } from "../component/FileManager/Dialogs/DeleteConfirmation";
import {
  DeleteFileService,
  DeleteReport,
  FileResponse,
  FileType,
  Metadata,
  RestoreReport,
  TrashedItem,
} from "../api/explorer";

export interface RecoveryBatch {
  accountId: string;
  session: number;
  entries: TrashedItem[];
}

function ownsPath(path: string, fs: "my" | "trash", accountId: string, allowRoot = false) {
  if (!accountId || typeof path !== "string" || /[?#\\]/.test(path)) return false;
  const [authority, ...parts] = path.slice("cloudreve://".length).split("/");
  if (!path.startsWith("cloudreve://") || (authority !== fs && authority !== accountId + "@" + fs)) return false;
  if (parts[parts.length - 1] === "") parts.pop();
  if (!parts.length) return allowRoot;
  try {
    return parts.every((segment) => {
      const name = decodeURIComponent(segment);
      return name && name !== "." && name !== ".." && !name.includes("/") && !name.includes("\0");
    });
  } catch {
    return false;
  }
}

export function deleteRequest(files: FileResponse[], options: DeleteOption, accountId?: string): DeleteFileService {
  const personal =
    !!accountId &&
    files.length > 0 &&
    files.every(
      (file) =>
        file.owned && file.id && (ownsPath(file.path, "my", accountId) || ownsPath(file.path, "trash", accountId)),
    );
  const recoverable =
    personal &&
    !options.skip_soft_delete &&
    !options.unlink &&
    files.every((file) => ownsPath(file.path, "my", accountId) && !file.metadata?.[Metadata.restore_uri]);
  return {
    uris: files.map((file) => file.path),
    ...options,
    ...(personal && { file_ids: files.map((file) => file.id) }),
    ...(recoverable && { report: true }),
  };
}

// Do not reconstruct paths from names, timestamps or the original directory.
// The server assigns a new trash URI each time a file is moved there.
export function deletionReceipts(files: FileResponse[], report: DeleteReport | undefined, accountId: string) {
  if (!Array.isArray(report?.trashed)) return [];
  const expected = new Set(
    files.filter((file) => file.owned && ownsPath(file.path, "my", accountId)).map((file) => file.id),
  );
  const paths = new Set<string>();
  const entries: TrashedItem[] = [];
  for (const entry of report.trashed) {
    if (!entry?.id || !expected.has(entry.id) || !entry.path || paths.has(entry.path)) continue;
    if (!ownsPath(entry.path, "trash", accountId) || !/^cloudreve:\/\/trash\/[^/]+$/.test(entry.path)) continue;
    expected.delete(entry.id);
    paths.add(entry.path);
    entries.push({ id: entry.id, path: entry.path });
  }
  return entries;
}

export function ownTrashFiles(files: FileResponse[], accountId?: string) {
  return (
    !!accountId &&
    files.length > 0 &&
    files.every((file) => !!file.owned && !!file.id && ownsPath(file.path, "trash", accountId))
  );
}

export function validRecoveryBatch(batch: RecoveryBatch) {
  if (!batch.accountId || !batch.entries.length) return false;
  const paths = new Set<string>();
  const ids = new Set<string>();
  for (const entry of batch.entries) {
    if (!entry.id || !ownsPath(entry.path, "trash", batch.accountId) || paths.has(entry.path) || ids.has(entry.id))
      return false;
    paths.add(entry.path);
    ids.add(entry.id);
  }
  return true;
}

export function validRestoreDestination(path: string, accountId: string) {
  return ownsPath(path, "my", accountId, true);
}

export function canRestoreHere(path: string, folder: FileResponse | undefined, accountId?: string) {
  if (!accountId || !folder?.owned || folder.type !== FileType.folder || folder.metadata?.[Metadata.share_redirect])
    return false;
  if (!validRestoreDestination(path, accountId) || !validRestoreDestination(folder.path, accountId)) return false;
  const local = (value: string) => value.replace("cloudreve://" + accountId + "@", "cloudreve://").replace(/\/$/, "");
  return local(folder.path) === local(path);
}

export function remainingReceipts(entries: TrashedItem[], result: RestoreReport | undefined) {
  if (!Array.isArray(result?.restored)) return undefined;
  const done = new Set(result.restored);
  return entries.filter((entry) => !done.has(entry.path));
}
