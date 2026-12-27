import SyncOutlined from "@mui/icons-material/SyncOutlined";
import { Alert, Button, Divider } from "@mui/material";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { defaultOpts, send } from "../../../api/request";
import { LoginResponse } from "../../../api/user";
import { useAppDispatch } from "../../../redux/hooks";
import { refreshUserSession } from "../../../redux/thunks/session";

const localRedirect = (path: string | null) => {
  if (!path?.startsWith("/")) return null;
  try {
    return new URL(path, location.href).origin === location.origin ? path : null;
  } catch {
    return null;
  }
};

export default function SSO({ onChallenge }: { onChallenge: (id: string, redirect: string | null) => void }) {
  const { t } = useTranslation();
  const dispatch = useAppDispatch();
  const opts = { ...defaultOpts, noCredential: true };
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [cancelled, setCancelled] = useState(false);
  const started = useRef(false);

  useEffect(() => {
    if (started.current) return;
    started.current = true;
    const q = new URLSearchParams(location.search);
    if (q.has("state") && (q.has("code") || q.has("error"))) {
      history.replaceState(history.state, "", "/session");
      const redirect = localRedirect(sessionStorage.getItem("oidcRedirect"));
      const binding = sessionStorage.getItem("oidcBind") === q.get("state");
      sessionStorage.removeItem("oidcRedirect");
      sessionStorage.removeItem("oidcBind");
      const data = { state: q.get("state"), code: q.get("code") };
      if (q.has("error")) {
        if (binding) {
          location.replace("/settings?tab=security");
          return;
        }
        setCancelled(true);
      } else if (binding) {
        dispatch(send("/session/oidc/link", { method: "POST", data }))
          .then(() => location.replace("/settings?tab=security"))
          .catch(() => setCancelled(true));
      } else {
        setBusy(true);
        dispatch(send<LoginResponse & { two_factor?: string }>("/session/oidc", { method: "POST", data }, opts))
          .then((res) => {
            if (res.two_factor) return onChallenge(res.two_factor, redirect);
            return dispatch(refreshUserSession(res, redirect));
          })
          .catch(() => setBusy(false));
      }
    }
    dispatch(send<string>("/session/oidc/name", {}, opts))
      .then(setName)
      .catch(() => {});
  }, []);

  const login = async () => {
    setBusy(true);
    setCancelled(false);
    try {
      const url = await dispatch(send<string>("/session/oidc", {}, opts));
      const redirect = localRedirect(new URLSearchParams(location.search).get("redirect"));
      sessionStorage.removeItem("oidcBind");
      if (redirect) sessionStorage.setItem("oidcRedirect", redirect);
      else sessionStorage.removeItem("oidcRedirect");
      location.assign(url);
    } catch {
      // The request handler displays the provider error. Leave local login usable.
      setBusy(false);
    }
  };

  return name ? (
    <>
      <Divider sx={{ my: 2 }} />
      {cancelled && (
        <Alert severity="info" sx={{ mb: 2 }}>
          {t("delighted.oidcCancelled")}
        </Alert>
      )}
      <Button
        fullWidth
        variant="outlined"
        disabled={busy}
        startIcon={<SyncOutlined />}
        onClick={login}
        sx={{ overflowWrap: "anywhere" }}
      >
        {t("delighted.loginWith", { name })}
      </Button>
    </>
  ) : null;
}
