import { useTranslation } from "react-i18next";
import { useEffect, useState } from "react";
import { Button, Stack, Typography } from "@mui/material";
import { send } from "../../../../api/request";
import { useAppDispatch } from "../../../../redux/hooks";
export default function Identity() {
  const { t } = useTranslation();
  const dispatch = useAppDispatch();
  const [state, set] = useState<{ name: string; linked: boolean }>();
  const refresh = () => dispatch(send("/session/oidc/status")).then(set);
  useEffect(() => {
    refresh().catch(() => {});
  }, []);
  if (!state || (!state.name && !state.linked)) return null;
  return (
    <Stack direction="row" spacing={2} alignItems="center">
      <Typography>{state.name || "OpenID Connect"}</Typography>
      <Button
        variant="outlined"
        onClick={async () => {
          if (state.linked) {
            if (confirm(t("delighted.unlinkWarning"))) {
              await dispatch(send("/session/oidc/link", { method: "DELETE" }));
              refresh();
            }
            return;
          }
          const url = await dispatch(send<string>("/session/oidc/link"));
          sessionStorage.setItem("oidcBind", new URL(url).searchParams.get("state")!);
          location.assign(url);
        }}
      >
        {state.linked ? t("delighted.unlink") : t("delighted.link")}
      </Button>
    </Stack>
  );
}
