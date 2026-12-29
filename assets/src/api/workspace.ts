import type { FileResponse, PaginationResults } from "./explorer.ts";
import { defaultOpts, send } from "./request.ts";
import type { User } from "./user.ts";

export type WorkspaceView = "recent" | "starred" | "reviews";
export type StorageView = "largest" | "versions";

export interface StorageUsage {
  current_bytes: number;
  history_bytes: number;
  history_count: number;
  auxiliary_bytes: number;
}

export interface WorkspacePage {
  files: FileResponse[];
  pagination: PaginationResults;
}

// Received shares are separate from both owned links and saved shortcuts.
// In particular there is no password, owner note, source path or purchase data.
export interface ReceivedShare {
  id: string;
  name?: string;
  source_type?: number;
  owner: Pick<User, "id" | "nickname" | "avatar">;
  created_at: string;
  access_mask: number;
  via: "user" | "group";
  password_protected?: boolean;
  price?: number;
  expires?: string;
}

interface ReceivedSharesPage {
  shares: ReceivedShare[];
  pagination: PaginationResults;
}

type WorkspaceChange = { starred: boolean; opened?: never } | { opened: boolean; starred?: never };

// Reads have an inline retry action. Recording an open must never interrupt the viewer.
const silent = () => ({ ...defaultOpts, bypassSnackbar: () => true });

export const getWorkspace = (view: WorkspaceView | StorageView, query: string, token?: string, signal?: AbortSignal) =>
  send<WorkspacePage>(
    "/file/workspace",
    { method: "GET", signal, params: { view, page_size: 30, next_page_token: token, q: query || undefined } },
    silent(),
  );

export const getStorageUsage = (signal?: AbortSignal) =>
  send<StorageUsage>("/file/workspace/storage", { method: "GET", signal }, silent());

export const getWorkspaceItem = (id: string, signal?: AbortSignal, accountId?: string) =>
  send<FileResponse>(
    `/file/workspace/${encodeURIComponent(id)}`,
    { method: "GET", signal },
    { ...silent(), accountId, background: !!accountId },
  );

export const updateWorkspace = (ids: string[], change: WorkspaceChange) =>
  send<void>("/file/workspace", { method: "PATCH", data: { ids, ...change } }, change.opened ? silent() : defaultOpts);

export const clearWorkspaceRecent = () => send<void>("/file/workspace/recent", { method: "DELETE" });

export const getReceivedShares = (query: string, token?: string, signal?: AbortSignal) =>
  send<ReceivedSharesPage>(
    "/share/received",
    { method: "GET", signal, params: { page_size: 30, next_page_token: token, q: query || undefined } },
    silent(),
  );
