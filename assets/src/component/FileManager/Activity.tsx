import {
  Alert,
  Avatar,
  Box,
  Button,
  Chip,
  DialogContent,
  Link,
  List,
  ListItemButton,
  MenuItem,
  Select,
  Stack,
  Typography,
} from "@mui/material";
import React, { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { ActivityEvent, fileActions } from "../../api/activity";
import { send } from "../../api/request";
import { useAppDispatch } from "../../redux/hooks";
import LoadingCircle from "../Common/LoadingCircle";
import UserAvatar from "../Common/User/UserAvatar";
import DraggableDialog from "../Dialogs/DraggableDialog";
import InPrivate from "../Icons/InPrivate";

const pageSize = 50;

export default function Activity({ file, uri }: { file: string; uri?: string }) {
  const { t } = useTranslation();
  const [items, setItems] = useState<ActivityEvent[]>([]);
  const [detail, select] = useState<ActivityEvent>();
  const [filter, setFilter] = useState("");
  const [page, go] = useState<number[]>([]);
  const [refresh, reload] = useState(0);
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);
  const dispatch = useAppDispatch();
  const action = (r: ActivityEvent) =>
    fileActions[r.action] ? t("dashboard:settings.event." + fileActions[r.action]) : r.action;
  const actor = (r: ActivityEvent) => r.actor_user?.nickname || t("delighted.guest");

  useEffect(() => {
    let active = true;
    setLoading(true);
    setFailed(false);
    const params = { before: page.at(-1), action: filter, uri };
    dispatch(send<ActivityEvent[]>("/file/activity/" + file, { params }))
      .then((r) => {
        if (active) setItems(r ?? []);
      })
      .catch(() => {
        if (active) setFailed(true);
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [dispatch, file, uri, page, filter, refresh]);

  return (
    <>
      <Select
        size="small"
        displayEmpty
        value={filter}
        onChange={(e) => {
          setFilter(e.target.value);
          go([]);
        }}
        inputProps={{ "aria-label": t("dashboard:event.type") }}
      >
        <MenuItem value="">{t("dashboard:audit.all")}</MenuItem>
        {Object.entries(fileActions).map(([key, value]) => (
          <MenuItem key={key} value={key}>
            {t("dashboard:settings.event." + value)}
          </MenuItem>
        ))}
      </Select>
      {loading && <LoadingCircle aria-label={t("fileManager.activity")} sx={{ my: 2 }} />}
      {failed ? (
        <Alert
          severity="error"
          action={<Button onClick={() => reload((n) => n + 1)}>{t("fileManager.refresh")}</Button>}
        >
          {t("dashboard:audit.loadError")}
        </Alert>
      ) : (
        !loading && (
          <List className="delighted-enter delighted-interactions" disablePadding>
            {items.map((r) => (
              <ListItemButton key={r.id} onClick={() => select(r)} sx={{ gap: 1.5, py: 1.25, px: 0, borderRadius: 1 }}>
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
                  </Typography>
                </Box>
                {!!r.status && (
                  <Chip size="small" variant="outlined" color="error" label={t("common:error") + " " + r.status} />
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
        title={t("dashboard:event.eventDialogTitle")}
        dialogProps={{ fullWidth: true, maxWidth: "sm", open: !!detail, onClose: () => select(undefined) }}
      >
        {detail && (
          <DialogContent>
            <Box
              sx={{
                display: "grid",
                gap: 2,
                gridTemplateColumns: { xs: "minmax(0,1fr)", sm: "repeat(2,minmax(0,1fr))" },
              }}
            >
              {[
                ["ID", detail.id],
                [t("dashboard:event.type"), action(detail)],
                [t("dashboard:event.datetime"), new Date(detail.created_at).toLocaleString()],
                [
                  t("dashboard:event.linkedUser"),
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
              ].map(([label, value]) => (
                <Box key={String(label)}>
                  <Typography variant="body2" fontWeight={600} gutterBottom>
                    {label}
                  </Typography>
                  <Typography variant="body2" color="text.secondary" sx={{ overflowWrap: "anywhere" }}>
                    {value}
                  </Typography>
                </Box>
              ))}
            </Box>
          </DialogContent>
        )}
      </DraggableDialog>
    </>
  );
}
