import type { CommentTarget, FileComment } from "../../../../api/comments";
import { FileResponse, Metadata, NavigatorCapability } from "../../../../api/explorer";
import Boolset from "../../../../util/boolset";
import CrUri, { Filesystem } from "../../../../util/uri";
import { isWorkspaceFile } from "../../../../util/workspace";

export type DiscussionTarget = CommentTarget & { accountId: string; shareId?: string };
export const maxCommentLength = 4000;

export function discussionTarget(file: FileResponse, accountId?: string): DiscussionTarget | undefined {
  if (!accountId || !file.id || !new Boolset(file.capability).enabled(NavigatorCapability.comment)) return;
  const target = { uri: file.path, file_id: file.id, accountId };
  if (isWorkspaceFile(file, accountId)) return target;

  const metadata = file.metadata ?? {};
  if (Metadata.restore_uri in metadata || Metadata.upload_session_id in metadata || Metadata.share_redirect in metadata)
    return;
  try {
    const uri = new CrUri(file.path);
    if (uri.fs() !== Filesystem.share || !uri.id()) return;
    return { ...target, shareId: uri.id() };
  } catch {
    return;
  }
}

export function inDiscussion(comment: FileComment, target: DiscussionTarget, parentId?: string): boolean {
  if (!comment.id || (comment.parent_id || undefined) !== parentId) return false;
  if (target.shareId) return comment.scope === "shared" && comment.share_id === target.shareId;
  return comment.scope === "private" || comment.scope === "shared";
}

export function validBody(body: string) {
  return body.trim().length > 0 && Array.from(body).length <= maxCommentLength;
}

export function failureType(error: unknown) {
  const { code, response } = (error ?? {}) as { code?: number; response?: { status?: number } };
  if (code === 409 || response?.status === 409) return "conflict";
  if (code === 403 || code === 404 || response?.status === 403 || response?.status === 404) return "denied";
  return "failed";
}
