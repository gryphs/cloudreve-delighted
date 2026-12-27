import {
  Alert,
  Avatar,
  Box,
  Button,
  Chip,
  Container,
  DialogContent,
  LinearProgress,
  Link,
  List,
  ListItemButton,
  MenuItem,
  Select,
  Stack,
  TextField,
  Typography,
} from "@mui/material";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { useLocation } from "react-router-dom";
import { send } from "../../api/request";
import { User } from "../../api/user";
import { useAppDispatch } from "../../redux/hooks";
import UserAvatar from "../Common/User/UserAvatar";
import DraggableDialog from "../Dialogs/DraggableDialog";
import InPrivate from "../Icons/InPrivate";
import PageContainer from "../Pages/PageContainer";
import PageHeader from "../Pages/PageHeader";

type PublicUser = Pick<User, "id" | "nickname" | "avatar">;
type Row = {
  id: number;
  actor?: number;
  actor_user?: PublicUser;
  target?: number;
  file?: { id: string; name: string };
  created_at: string;
  action?: string;
  status?: number;
  ip?: string;
  agent?: string;
  correlation_id?: string;
  reason?: string;
  detail?: string;
  kind?: "share" | "user";
  target_hash?: string;
  target_user?: PublicUser;
  resolved?: boolean;
  resolved_by?: number;
  resolved_at?: string;
};

const pageSize = 50;
const actions: Record<string, string> = {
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
const routes: Record<string, string> = {
  login_password: "login_password",
  login_passkey: "login_passkey",
  login_2fa: "login_2fa",
  login_oidc: "login_oidc",
  "POST /api/v4/session/token": "user_login",
  "POST /api/v4/user": "user_signup",
  "POST /api/v4/abuse": "report_abuse",
  "PATCH /api/v4/admin/abuse/:id": "resolve_abuse",
  "PATCH /api/v4/admin/settings": "update_settings",
  "PUT /api/v4/admin/group/:id": "group_changed",
  "PUT /api/v4/admin/policy": "create_policy",
  "PUT /api/v4/admin/policy/:id": "update_policy",
  "DELETE /api/v4/admin/policy/:id": "delete_policy",
  "POST /api/v4/session/oidc/link": "link_account",
  "DELETE /api/v4/session/oidc/link": "unlink_account",
  "POST /api/v4/session/oauth/token": "oauth_token_exchange",
  "DELETE /api/v4/session/oauth/grant/:app_id": "oauth_grant_revoke",
  "DELETE /api/v4/share/:id": "delete_share",
  "DELETE /api/v4/share": "delete_share",
  "POST /api/v4/share/:id/purchase": "purchase_share",
  "POST /api/v4/workflow/relocate": "relocate",
  "POST /api/v4/workflow/archive": "create_archive",
  "POST /api/v4/workflow/extract": "extract_archive",
  "POST /api/v4/workflow/import": "file_imported",
  "POST /api/v4/file/version/current": "set_current_version",
  "DELETE /api/v4/file/version": "delete_version",
  "PUT /api/v4/file/source": "get_direct_link",
  "DELETE /api/v4/file/source/:id": "delete_direct_link",
  "PATCH /api/v4/file/view": "update_view",
};

export default function Activity({ file, uri }: { file?: string; uri?: string }) {
  const { t } = useTranslation();
  const reports = useLocation().pathname === "/admin/abuse";
  const [items, setItems] = useState<Row[]>([]);
  const [detail, select] = useState<Row>();
  const [filter, setFilter] = useState("");
  const [page, go] = useState<number[]>([]);
  const [refresh, reload] = useState(0);
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);
  const [saving, setSaving] = useState(false);
  const dispatch = useAppDispatch();
  const endpoint = file ? "/file/activity/" + file : reports ? "/admin/abuse" : "/admin/activity";
  const action = (r: Row) => {
    const key = r.action && (actions[r.action] ?? routes[r.action]);
    return r.reason ?? (key ? t("dashboard:settings.event." + key) : r.action);
  };
  const actor = (r: Row) => r.actor_user?.nickname || (r.actor ? "#" + r.actor : t("delighted.guest"));
  const target = (r: Row) => r.target_user?.nickname || r.file?.name || (r.target ? "#" + r.target : "");
  const changeFilter = (value: string) => {
    setFilter(value);
    go([]);
  };
  useEffect(() => {
    let active = true;
    setLoading(true);
    setFailed(false);
    const localized = file
      ? undefined
      : Object.entries({ ...actions, ...routes }).find(
          ([, label]) => t("dashboard:settings.event." + label) === filter.trim(),
        );
    const params = reports
      ? { offset: page.length * pageSize }
      : { before: page.at(-1), action: localized?.[0] ?? filter, uri };
    const timer = setTimeout(
      () => {
        dispatch(send<Row[]>(endpoint, { params }))
          .then((r) => {
            if (active) setItems(r ?? []);
          })
          .catch(() => {
            if (active) setFailed(true);
          })
          .finally(() => {
            if (active) setLoading(false);
          });
      },
      !file && filter ? 250 : 0,
    );
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [dispatch, endpoint, reports, file, uri, page, filter, refresh, t]);
  const resolveReport = async () => {
    if (!detail || saving) return;
    setSaving(true);
    try {
      await dispatch(send(endpoint + "/" + detail.id, { method: "PATCH" }));
      select(undefined);
      reload((n) => n + 1);
    } catch {
      // send already displays the error. Keep the report open for retrying.
    } finally {
      setSaving(false);
    }
  };

  const fields = detail
    ? ([
        ["ID", detail.id],
        [t(reports ? "delighted.reason" : "dashboard:event.type"), action(detail)],
        ["IP", detail.ip],
        [t("dashboard:event.datetime"), new Date(detail.created_at).toLocaleString()],
        [t("dashboard:event.correlationId"), detail.correlation_id],
        [
          t(reports ? "dashboard:abuseReport.reporter" : "dashboard:event.linkedUser"),
          detail.actor_user ? (
            <Link
              href={"/profile/" + encodeURIComponent(detail.actor_user.id)}
              target="_blank"
              rel="noopener noreferrer"
            >
              {actor(detail)}
            </Link>
          ) : (
            actor(detail)
          ),
        ],
        [
          t(reports ? "delighted.subject" : "dashboard:event.linkedFile"),
          detail.target_hash ? (
            <Link
              href={(detail.kind === "user" ? "/profile/" : "/s/") + encodeURIComponent(detail.target_hash)}
              target="_blank"
              rel="noopener noreferrer"
            >
              {target(detail)}
            </Link>
          ) : (
            target(detail)
          ),
        ],
        [t("dashboard:audit.resolvedBy"), detail.resolved_by && "#" + detail.resolved_by],
        [t("dashboard:audit.resolvedAt"), detail.resolved_at && new Date(detail.resolved_at).toLocaleString()],
        [t("delighted.detail"), detail.detail],
        [t("dashboard:event.userAgent"), detail.agent],
      ] as const)
    : [];

  const content = (
    <>
      {file ? (
        <Select
          size="small"
          displayEmpty
          value={filter}
          onChange={(e) => changeFilter(e.target.value)}
          inputProps={{ "aria-label": t("dashboard:event.type") }}
        >
          <MenuItem value="">{t("dashboard:audit.all")}</MenuItem>
          {Object.entries(actions).map(([key, value]) => (
            <MenuItem key={key} value={key}>
              {t("dashboard:settings.event." + value)}
            </MenuItem>
          ))}
        </Select>
      ) : (
        !reports && (
          <TextField
            size="small"
            label={t("dashboard:event.event")}
            value={filter}
            slotProps={{ htmlInput: { maxLength: 180 } }}
            onChange={(e) => changeFilter(e.target.value)}
          />
        )
      )}
      <Box sx={{ height: 4, mt: 1 }}>{loading && <LinearProgress />}</Box>
      {failed ? (
        <Alert
          severity="error"
          action={<Button onClick={() => reload((n) => n + 1)}>{t("fileManager.refresh")}</Button>}
        >
          {t("dashboard:audit.loadError")}
        </Alert>
      ) : (
        !loading && (
          <List disablePadding>
            {items.map((r) => (
              <ListItemButton
                key={r.id}
                onClick={() => select(r)}
                sx={{ gap: 1.5, py: 1.25, px: file ? 0 : 1, borderRadius: 1 }}
              >
                {r.actor_user ? (
                  <UserAvatar user={{ ...r.actor_user, created_at: "" }} sx={{ width: 40, height: 40 }} />
                ) : (
                  <Avatar>
                    <InPrivate />
                  </Avatar>
                )}
                <Box sx={{ minWidth: 0, flex: 1 }}>
                  <Stack direction="row" spacing={1} useFlexGap flexWrap="wrap" alignItems="baseline">
                    <Typography variant="body2" fontWeight={600} noWrap>
                      {actor(r)}
                    </Typography>
                    <Typography variant="caption" color="text.secondary">
                      {new Date(r.created_at).toLocaleString()}
                    </Typography>
                  </Stack>
                  <Typography variant="body2" color="text.secondary" noWrap>
                    {action(r)}
                    {target(r) && " · " + target(r)}
                  </Typography>
                </Box>
                {(reports || !!r.status || !file) && (
                  <Chip
                    size="small"
                    variant="outlined"
                    color={reports ? (r.resolved ? "success" : "warning") : r.status ? "error" : "default"}
                    label={
                      reports
                        ? t(r.resolved ? "dashboard:audit.resolved" : "dashboard:audit.pending")
                        : r.status
                          ? t("common:error") + " " + r.status
                          : t("dashboard:audit.success")
                    }
                  />
                )}
              </ListItemButton>
            ))}
            {!items.length && (
              <Typography sx={{ py: 3 }} color="text.secondary">
                {t("dashboard:audit.empty")}
              </Typography>
            )}
          </List>
        )
      )}
      {(page.length > 0 || items.length === pageSize) && (
        <Stack direction="row" justifyContent="flex-end" sx={{ mt: 1 }}>
          <Button disabled={loading || !page.length} onClick={() => go(page.slice(0, -1))}>
            {t("dashboard:audit.previous")}
          </Button>
          <Button
            disabled={loading || failed || items.length < pageSize}
            onClick={() => go([...page, items.at(-1)!.id])}
          >
            {t("dashboard:audit.next")}
          </Button>
        </Stack>
      )}
      <DraggableDialog
        title={t(reports ? "dashboard:audit.reportDetails" : "dashboard:event.eventDialogTitle")}
        dialogProps={{
          fullWidth: true,
          maxWidth: file || reports ? "sm" : "md",
          open: !!detail,
          onClose: () => select(undefined),
        }}
        loading={saving}
        showActions={reports && !detail?.resolved}
        showCancel
        okText={t("dashboard:audit.resolve")}
        onAccept={resolveReport}
      >
        <DialogContent>
          <Box
            sx={{
              display: "grid",
              gap: 2,
              gridTemplateColumns: {
                xs: "minmax(0, 1fr)",
                sm: file || reports ? "repeat(2,minmax(0,1fr))" : "repeat(4,minmax(0,1fr))",
              },
            }}
          >
            {fields.map(([label, value]) =>
              value ? (
                <Box
                  key={label}
                  sx={{
                    gridColumn:
                      label === t("dashboard:event.userAgent") || label === t("delighted.detail")
                        ? "1 / -1"
                        : undefined,
                  }}
                >
                  <Typography variant="body2" fontWeight={600} gutterBottom>
                    {label}
                  </Typography>
                  <Typography
                    variant="body2"
                    color="text.secondary"
                    sx={{ overflowWrap: "anywhere", whiteSpace: "pre-wrap" }}
                  >
                    {value}
                  </Typography>
                </Box>
              ) : null,
            )}
          </Box>
          {!file && !reports && detail && (
            <>
              <Typography variant="body2" fontWeight={600} sx={{ mt: 2 }}>
                {t("dashboard:event.rawContent")}
              </Typography>
              <Box
                component="pre"
                sx={{
                  whiteSpace: "pre-wrap",
                  overflowWrap: "anywhere",
                  fontSize: 13,
                  bgcolor: "action.hover",
                  p: 2,
                  borderRadius: 1,
                }}
              >
                {JSON.stringify(detail, null, 2)}
              </Box>
            </>
          )}
        </DialogContent>
      </DraggableDialog>
    </>
  );
  if (file) return content;
  return (
    <PageContainer>
      <Container maxWidth="lg">
        <PageHeader
          title={t(reports ? "dashboard:nav.abuseReport" : "dashboard:nav.events")}
          onRefresh={() => reload((n) => n + 1)}
          loading={loading}
        />
        {content}
      </Container>
    </PageContainer>
  );
}
