import { useEffect, useState } from "react";
import { Button, Stack, Typography } from "@mui/material";
import { send } from "../../../../api/request";
import { useAppDispatch } from "../../../../redux/hooks";
export default function Identity() {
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
            if (confirm("解除绑定后，需要使用其他登录方式。确定继续？")) {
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
        {state.linked ? "解除绑定" : "绑定账号"}
      </Button>
    </Stack>
  );
}
