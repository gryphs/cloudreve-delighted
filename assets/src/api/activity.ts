import type { User } from "./user";
import type { PaginationResults } from "./explorer";

export type PublicUser = Pick<User, "id" | "nickname" | "avatar">;

interface RecordInfo {
  id: number;
  created_at: string;
  actor?: number;
  actor_user?: PublicUser;
  target?: number;
  file?: { id: string; name: string; type: number };
}

export interface ActivityEvent extends RecordInfo {
  action: string;
  status?: number;
  ip?: string;
  agent?: string;
  correlation_id?: string;
}

export interface AbuseReport extends RecordInfo {
  kind: "share" | "user";
  reason: string;
  detail?: string;
  target: number;
  target_hash: string;
  target_user?: PublicUser;
  resolved?: boolean;
  resolved_by?: number;
  resolved_at?: string;
  resolver?: PublicUser;
}

export type AuditRecord = ActivityEvent | AbuseReport;

export interface AuditPage {
  items: AuditRecord[];
  pagination: PaginationResults;
  counts: Record<string, number>;
  snapshot: number;
}

export const fileActions: Record<string, string> = {
  create: "file_create",
  modify: "entity_uploaded",
  rename: "file_rename",
  move: "move_to",
  delete: "delete_file",
  permissions: "set_file_permission",
  policy: "set_storage_policy",
  metadata: "update_metadata",
  share: "share",
  share_update: "edit_share",
  download: "entity_downloaded",
};
export const eventLabels: Record<string, string> = {
  ...fileActions,
  login_password: "login_password",
  login_passkey: "login_passkey",
  login_2fa: "login_2fa",
  login_oidc: "login_oidc",
  "POST /api/v4/session/token": "user_login",
  "POST /api/v4/session/token/2fa": "login_2fa",
  "DELETE /api/v4/session/token": "user_logout",
  "POST /api/v4/session/authn": "login_passkey",
  "POST /api/v4/session/oidc": "login_oidc",
  "POST /api/v4/user": "user_signup",
  "POST /api/v4/user/reset": "request_password_reset",
  "PATCH /api/v4/user/reset/:id": "reset_password",
  "PUT /api/v4/user/setting/avatar": "change_avatar",
  "PATCH /api/v4/user/setting": "account_settings",
  "POST /api/v4/user/authn": "add_passkey",
  "DELETE /api/v4/user/authn": "remove_passkey",
  "PUT /api/v4/devices/dav": "webdav_account_create",
  "PATCH /api/v4/devices/dav/:id": "webdav_account_update",
  "DELETE /api/v4/devices/dav/:id": "webdav_account_delete",
  "POST /api/v4/abuse": "report_abuse",
  "PATCH /api/v4/admin/abuse/:id": "resolve_abuse",
  "PATCH /api/v4/admin/settings": "update_settings",
  "PUT /api/v4/admin/user": "create_user",
  "PUT /api/v4/admin/user/:id": "update_user",
  "POST /api/v4/admin/user/batch/delete": "delete_user",
  "PUT /api/v4/admin/group": "create_group",
  "DELETE /api/v4/admin/group/:id": "delete_group",
  "PUT /api/v4/admin/group/:id": "group_changed",
  "PUT /api/v4/admin/policy": "create_policy",
  "PUT /api/v4/admin/policy/:id": "update_policy",
  "DELETE /api/v4/admin/policy/:id": "delete_policy",
  "PUT /api/v4/admin/node": "create_node",
  "PUT /api/v4/admin/node/:id": "update_node",
  "DELETE /api/v4/admin/node/:id": "delete_node",
  "POST /api/v4/admin/share/batch/delete": "delete_share",
  "POST /api/v4/admin/file/batch/delete": "delete_file",
  "POST /api/v4/session/oidc/link": "link_account",
  "DELETE /api/v4/session/oidc/link": "unlink_account",
  "POST /api/v4/session/oauth/consent": "oauth_grant_create",
  "POST /api/v4/session/oauth/token": "oauth_token_exchange",
  "DELETE /api/v4/session/oauth/grant/:app_id": "oauth_grant_revoke",
  "DELETE /api/v4/share/:id": "delete_share",
  "DELETE /api/v4/share": "delete_share",
  "POST /api/v4/share/:id/purchase": "purchase_share",
  "POST /api/v4/workflow/relocate": "relocate",
  "POST /api/v4/workflow/archive": "create_archive",
  "POST /api/v4/workflow/extract": "extract_archive",
  "POST /api/v4/workflow/import": "file_imported",
  "PUT /api/v4/file/upload": "start_upload",
  "DELETE /api/v4/file/upload": "cancel_upload",
  "POST /api/v4/file/restore": "restore_file",
  "DELETE /api/v4/file/trash": "empty_trash",
  "POST /api/v4/file/url": "get_file_url",
  "PUT /api/v4/file/viewerSession": "viewer_session",
  "POST /api/v4/file/version/current": "set_current_version",
  "DELETE /api/v4/file/version": "delete_version",
  "PUT /api/v4/file/source": "get_direct_link",
  "DELETE /api/v4/file/source/:id": "delete_direct_link",
  "PATCH /api/v4/file/view": "update_view",
};
