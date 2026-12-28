import { Box, DialogContent, Stack, TextField, Typography, useMediaQuery, useTheme } from "@mui/material";
import { lazy, Suspense, useContext, useState } from "react";
import { useTranslation } from "react-i18next";
import LoadingCircle from "../../../Common/LoadingCircle";
import { SecondaryButton } from "../../../Common/StyledComponents";
import DraggableDialog from "../../../Dialogs/DraggableDialog";
import { SettingContext } from "../SettingWrapper";

const MonacoEditor = lazy(() => import("../../../Viewers/CodeViewer/MonacoEditor"));

function validURL(input: string) {
  try {
    const url = new URL(input);
    return url.protocol === "https:" && !url.username && !url.password && !url.hash;
  } catch {
    return false;
  }
}

function issuerFrom(document: string) {
  try {
    const data = JSON.parse(document);
    if (!["issuer", "authorization_endpoint", "token_endpoint", "jwks_uri"].every((key) => validURL(data[key])))
      return "";
    return typeof data.issuer === "string" && !data.issuer.includes("?") ? data.issuer : "";
  } catch {
    return "";
  }
}

export default function DiscoveryDocument() {
  const { t } = useTranslation("dashboard");
  const { values, setSettings } = useContext(SettingContext);
  const theme = useTheme();
  const mobile = useMediaQuery(theme.breakpoints.down("sm"));
  const [url, setURL] = useState<string>();
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);
  const document = values.oidc_discovery || "";
  const invalid = !!document && !issuerFrom(document);
  const updateDocument = (value: string) => {
    const issuer = issuerFrom(value);
    setSettings({ oidc_discovery: value, ...(issuer ? { oidc_issuer: issuer } : {}) });
  };
  const importDocument = async () => {
    if (!url || !validURL(url)) return;
    setLoading(true);
    setFailed(false);
    try {
      const result = await fetch(url, {
        credentials: "omit",
        referrerPolicy: "no-referrer",
        redirect: "error",
        signal: AbortSignal.timeout(12000),
      });
      if (!result.ok || Number(result.headers.get("content-length")) > 131072) throw new Error();
      const text = JSON.stringify(await result.json(), null, 2);
      if (new TextEncoder().encode(text).length > 131072 || !issuerFrom(text)) throw new Error();
      updateDocument(text);
      setURL(undefined);
    } catch {
      setFailed(true);
    } finally {
      setLoading(false);
    }
  };
  return (
    <Stack spacing={0.75} sx={{ minWidth: 0 }}>
      <Typography variant="body2" fontWeight={600}>
        {t("settings.oidcWellknown")}
      </Typography>
      <Box>
        <SecondaryButton
          size="small"
          variant="contained"
          onClick={() => {
            setFailed(false);
            setURL(
              values.oidc_issuer ? values.oidc_issuer.replace(/\/$/, "") + "/.well-known/openid-configuration" : "",
            );
          }}
        >
          {t("settings.importFromWellknown")}
        </SecondaryButton>
      </Box>
      {mobile ? (
        <TextField
          name="oidc_discovery"
          multiline
          rows={5}
          value={document}
          error={invalid}
          size="small"
          onChange={(event) => updateDocument(event.target.value)}
          slotProps={{ htmlInput: { "aria-label": t("settings.oidcWellknown"), spellCheck: false, maxLength: 131072 } }}
          sx={{ "& textarea": { fontFamily: "monospace", fontSize: "0.8rem" } }}
        />
      ) : (
        <Box sx={{ minWidth: 0, overflow: "hidden" }}>
          <Suspense fallback={<LoadingCircle aria-label={t("settings.oidcWellknown")} sx={{ my: 2 }} />}>
            <MonacoEditor
              value={document}
              onChange={updateDocument}
              height="150px"
              minHeight="150px"
              language="json"
              theme={theme.palette.mode === "dark" ? "vs-dark" : "vs"}
              options={{
                minimap: { enabled: false },
                automaticLayout: true,
                fontSize: 13,
                scrollBeyondLastLine: false,
                ariaLabel: t("settings.oidcWellknown"),
              }}
            />
          </Suspense>
        </Box>
      )}
      {invalid && (
        <Typography variant="caption" color="error" role="alert">
          {t("settings.oidcDiscoveryInvalid")}
        </Typography>
      )}
      <DraggableDialog
        title={t("settings.importOidc")}
        dialogProps={{ open: url !== undefined, maxWidth: "sm", fullWidth: true, onClose: () => setURL(undefined) }}
        showCancel
        showActions
        onAccept={importDocument}
        loading={loading}
        disabled={!url || !validURL(url)}
      >
        <DialogContent>
          <TextField
            autoFocus
            fullWidth
            type="url"
            size="small"
            margin="dense"
            value={url ?? ""}
            label={t("settings.oidcWellknownUrl")}
            placeholder="https://login.example.org/.well-known/openid-configuration"
            error={failed || (!!url && !validURL(url))}
            onChange={(event) => {
              setFailed(false);
              setURL(event.target.value);
            }}
            helperText={failed && t("settings.oidcDiscoveryFailed")}
          />
        </DialogContent>
      </DraggableDialog>
    </Stack>
  );
}
