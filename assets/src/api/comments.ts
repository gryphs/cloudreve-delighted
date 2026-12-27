import type { PaginationResults } from "./explorer";
import { defaultOpts, send } from "./request";
import type { User } from "./user";

export interface CommentTarget {
  file_id: string;
  uri: string;
}

export type CommentStatus = "open" | "resolved" | "all";

export interface FileComment {
  id: string;
  parent_id?: string;
  body: string;
  author?: Pick<User, "id" | "nickname" | "avatar"> | null;
  created_at: string;
  updated_at: string;
  revision: number;
  scope: "private" | "shared";
  share_id?: string;
  reply_count?: number;
  resolved?: boolean;
  deleted?: boolean;
  can_edit?: boolean;
  can_delete?: boolean;
  can_resolve?: boolean;
  can_reply?: boolean;
}

export interface CommentPage {
  comments: FileComment[];
  pagination: PaginationResults;
}

type Version = Pick<FileComment, "id" | "revision">;
type Update = { body: string; resolved?: never } | { resolved: boolean; body?: never };

// The URI can carry a password. Even reads go in the JSON body. Avoid
// automatic retries of writes and present failures in the originating panel.
function request<T>(
  method: "POST" | "PUT" | "PATCH" | "DELETE",
  target: CommentTarget,
  fields: Record<string, unknown>,
  signal?: AbortSignal,
) {
  return send<T>(
    method === "POST" ? "/file/comments/list" : "/file/comments",
    { method, signal, data: { file_id: target.file_id, uri: target.uri, ...fields } },
    { ...defaultOpts, skipLockConflict: true, bypassSnackbar: () => true },
  );
}

export function listComments(
  target: CommentTarget,
  status: CommentStatus,
  parentId?: string,
  token?: string,
  signal?: AbortSignal,
) {
  return request<CommentPage>(
    "POST",
    target,
    { status: parentId ? undefined : status, parent_id: parentId, page_size: 30, next_page_token: token },
    signal,
  );
}

export function createComment(target: CommentTarget, body: string, parentId?: string, signal?: AbortSignal) {
  return request<FileComment>("PUT", target, { body, parent_id: parentId }, signal);
}

export function updateComment(target: CommentTarget, { id, revision }: Version, change: Update, signal?: AbortSignal) {
  return request<FileComment>("PATCH", target, { id, revision, ...change }, signal);
}

export function deleteComment(target: CommentTarget, { id, revision }: Version, signal?: AbortSignal) {
  return request<void>("DELETE", target, { id, revision }, signal);
}
