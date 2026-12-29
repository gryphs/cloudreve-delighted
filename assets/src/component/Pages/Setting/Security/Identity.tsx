import { Button, Stack, Typography } from "@mui/material";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { send } from "../../../../api/request";
import { useAppDispatch } from "../../../../redux/hooks";
import { confirmOperation } from "../../../../redux/thunks/dialog";
import SettingForm from "../SettingForm";

interface IdentityStatus {
  name: string;
  linked: boolean;
}

export default function Identity() {
  const { t } = useTranslation();
  const dispatch = useAppDispatch();
  const [status, setStatus] = useState<IdentityStatus>();
  const [busy, setBusy] = useState(false);
  const refresh = () => dispatch(send<IdentityStatus>("/session/oidc/status")).then(setStatus);
  useEffect(() => {
    refresh().catch(() => {});
  }, []);
  if (!status || (!status.name && !status.linked)) return null;

  const changeBinding = async () => {
    setBusy(true);
    try {
      if (status.linked) {
        await dispatch(confirmOperation(t("delighted.unlinkWarning")));
        await dispatch(send("/session/oidc/link", { method: "DELETE" }));
        await refresh();
        return;
      }
      const url = await dispatch(send<string>("/session/oidc/link"));
      const state = new URL(url).searchParams.get("state");
      if (!state) return;
      sessionStorage.removeItem("oidcRedirect");
      sessionStorage.setItem("oidcBind", state);
      location.assign(url);
    } catch {
      // Confirmation can be dismissed. API errors already have a notification.
    } finally {
      setBusy(false);
    }
  };

  return (
    <SettingForm title="OpenID Connect">
      <Stack
        direction="row"
        alignItems="center"
        justifyContent="space-between"
        flexWrap="wrap"
        gap={1.5}
        sx={{ border: 1, borderColor: "divider", borderRadius: 1, px: { xs: 1.5, sm: 2 }, py: 1.25 }}
      >
        {status.name && (
          <Typography variant="body2" fontWeight={500} sx={{ flex: "1 1 8rem", minWidth: 0, overflowWrap: "anywhere" }}>
            {status.name}
          </Typography>
        )}
        <Button variant="outlined" disabled={busy} onClick={changeBinding} sx={{ flexShrink: 0 }}>
          {status.linked ? t("delighted.unlink") : t("delighted.link")}
        </Button>
      </Stack>
    </SettingForm>
  );
}
