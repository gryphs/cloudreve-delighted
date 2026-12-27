import type { FileResponse, PaginationResults } from "./explorer.ts";
import { defaultOpts, send } from "./request.ts";

export type WorkspaceView = "recent" | "starred";

export interface WorkspacePage {
  files: FileResponse[];
  pagination: PaginationResults;
}

type WorkspaceChange = { starred: boolean; opened?: never } | { opened: boolean; starred?: never };

// Reads have an inline retry action. Recording an open must never interrupt the viewer.
const silent = () => ({ ...defaultOpts, bypassSnackbar: () => true });

export const getWorkspace = (view: WorkspaceView, query: string, token?: string, signal?: AbortSignal) =>
  send<WorkspacePage>(
    "/file/workspace",
    { method: "GET", signal, params: { view, page_size: 30, next_page_token: token, q: query || undefined } },
    silent(),
  );

export const getWorkspaceItem = (id: string, signal?: AbortSignal) =>
  send<FileResponse>(`/file/workspace/${encodeURIComponent(id)}`, { method: "GET", signal }, silent());

export const updateWorkspace = (ids: string[], change: WorkspaceChange) =>
  send<void>("/file/workspace", { method: "PATCH", data: { ids, ...change } }, change.opened ? silent() : defaultOpts);

export const clearWorkspaceRecent = () => send<void>("/file/workspace/recent", { method: "DELETE" });
