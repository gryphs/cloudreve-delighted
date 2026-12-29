import HistoryOutlined from "@mui/icons-material/HistoryOutlined";
import { DialogContent, List, ListItem, Stack, Typography } from "@mui/material";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { send } from "../../../../api/request";
import { useAppDispatch } from "../../../../redux/hooks";
import { SecondaryButton } from "../../../Common/StyledComponents";
import DraggableDialog from "../../../Dialogs/DraggableDialog";
import SettingForm from "../SettingForm";

interface Login {
  id: number;
  created_at: string;
  action: string;
  ip: string;
  agent: string;
}

export default function RecentLogins() {
  const { t, i18n } = useTranslation();
  const dispatch = useAppDispatch();
  const [rows, setRows] = useState<Login[]>();
  const [busy, setBusy] = useState(false);
  const show = async () => {
    setBusy(true);
    try {
      setRows(await dispatch(send<Login[]>("/session/logins")));
    } catch {
      // The request handler displays a notification. Allow a retry.
    } finally {
      setBusy(false);
    }
  };

  return (
    <SettingForm>
      <SecondaryButton variant="contained" startIcon={<HistoryOutlined />} onClick={show} loading={busy}>
        {t("delighted.recentLogins")}
      </SecondaryButton>
      <DraggableDialog
        title={t("delighted.recentLogins")}
        dialogProps={{
          className: "delighted-interactions",
          open: !!rows,
          maxWidth: "sm",
          fullWidth: true,
          sx: {
            "& .MuiDialog-paper": { mx: { xs: 2, sm: 4 }, width: { xs: "calc(100% - 32px)", sm: "calc(100% - 64px)" } },
            "& .MuiDialogTitle-root": { px: { xs: 2, sm: 3 }, fontWeight: 600, lineHeight: 1.4 },
          },
          onClose: () => setRows(undefined),
        }}
      >
        <DialogContent sx={{ px: { xs: 2, sm: 3 }, pb: { xs: 2, sm: 3 } }}>
          {rows?.length ? (
            <List disablePadding sx={{ border: 1, borderColor: "divider", borderRadius: 1 }}>
              {rows.map((row, i) => (
                <ListItem key={row.id} divider={i < rows.length - 1} sx={{ px: { xs: 1.5, sm: 2 }, py: 1.25 }}>
                  <Stack spacing={0.5} sx={{ minWidth: 0, overflowWrap: "anywhere", width: "100%" }}>
                    <Stack
                      direction="row"
                      flexWrap="wrap"
                      alignItems="baseline"
                      justifyContent="space-between"
                      gap={0.5}
                    >
                      <Typography variant="subtitle2">{t("dashboard:settings.event." + row.action)}</Typography>
                      <Typography component="time" dateTime={row.created_at} color="text.secondary" variant="caption">
                        {new Date(row.created_at).toLocaleString(i18n.language)}
                      </Typography>
                    </Stack>
                    <Typography variant="body2">
                      {t("delighted.loginAddress")} · {row.ip}
                    </Typography>
                    {row.agent && (
                      <Typography variant="caption" color="text.secondary" sx={{ lineHeight: 1.6 }}>
                        {t("delighted.loginDevice")} · {row.agent}
                      </Typography>
                    )}
                  </Stack>
                </ListItem>
              ))}
            </List>
          ) : rows?.length === 0 ? (
            <Typography variant="body2" color="text.secondary">
              {t("delighted.noLogins")}
            </Typography>
          ) : null}
        </DialogContent>
      </DraggableDialog>
    </SettingForm>
  );
}
