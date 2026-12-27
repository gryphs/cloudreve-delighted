import { useTranslation } from "react-i18next";
import { Button, Divider } from "@mui/material";
import { useState, useEffect, useRef } from "react";
import { send, defaultOpts } from "../../../api/request";
import { LoginResponse } from "../../../api/user";
import { useAppDispatch } from "../../../redux/hooks";
import { refreshUserSession } from "../../../redux/thunks/session";
export default function SSO({ onChallenge }: { onChallenge: (id: string) => void }) {
  const { t } = useTranslation();
  const dispatch = useAppDispatch(),
    [name, setName] = useState("");
  const started = useRef(false);
  const opts = { ...defaultOpts, noCredential: true };
  useEffect(() => {
    if (started.current) return;
    started.current = true;
    const q = new URLSearchParams(location.search);
    if (q.has("state") && q.has("code")) {
      history.replaceState(null, "", "/session");
      const redirect = sessionStorage.getItem("oidcRedirect");
      sessionStorage.removeItem("oidcRedirect");
      const binding = sessionStorage.getItem("oidcBind") === q.get("state");
      sessionStorage.removeItem("oidcBind");
      const data = { state: q.get("state"), code: q.get("code") };
      if (binding) {
        dispatch(send("/session/oidc/link", { method: "POST", data }))
          .then(() => location.assign("/settings?tab=security"))
          .catch(() => {});
        return;
      }
      dispatch(send<LoginResponse & { two_factor?: string }>("/session/oidc", { method: "POST", data }, opts))
        .then((res) => {
          if (res.two_factor) {
            onChallenge(res.two_factor);
            return;
          }
          dispatch(refreshUserSession(res, redirect));
        })
        .catch(() => {});
    }
    dispatch(send<string>("/session/oidc/name", {}, opts))
      .then(setName)
      .catch(() => {});
  }, []);
  return name ? (
    <>
      <Divider sx={{ my: 2 }} />
      <Button
        fullWidth
        variant="outlined"
        onClick={async () => {
          const redirect = new URLSearchParams(location.search).get("redirect");
          if (redirect?.startsWith("/") && new URL(redirect, location.href).origin === location.origin)
            sessionStorage.setItem("oidcRedirect", redirect);
          location.assign(await dispatch(send<string>("/session/oidc", {}, opts)));
        }}
      >
        {t("delighted.loginWith", { name })}
      </Button>
    </>
  ) : null;
}
