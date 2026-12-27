import DiscoveryDocument from "./DiscoveryDocument";
import ExpandMoreRounded from "@mui/icons-material/ExpandMoreRounded";
import {
  Accordion,
  AccordionDetails,
  styled,
  FormControlLabel,
  Stack,
  Switch,
  TextField,
  Typography,
} from "@mui/material";
import MuiAccordionSummary, { AccordionSummaryProps } from "@mui/material/AccordionSummary";
import { useContext, useState } from "react";
import { useTranslation } from "react-i18next";
import { StyledCheckbox } from "../../../Common/StyledComponents";
import { SettingContext } from "../SettingWrapper";

export const AccordionSummary = styled((props: AccordionSummaryProps) => <MuiAccordionSummary {...props} />)(
  ({ theme }) => ({
    fontSize: theme.typography.body2.fontSize,
    paddingLeft: theme.spacing(4),
    "& .MuiFormControlLabel-label": {
      fontSize: theme.typography.body2.fontSize,
    },
    "& .MuiCheckbox-root": {
      marginRight: theme.spacing(2),
    },
  }),
);

export const StyledAccordion = styled(Accordion)(({ theme }) => ({
  boxShadow: "none",
  border: `1px solid ${theme.palette.divider}`,
  "&::before": {
    display: "none",
  },
}));

function callbackAddress(siteURL?: string) {
  const urls = (siteURL || location.origin).split(",").filter((url) => {
    try {
      return !!new URL(url).host;
    } catch {
      return false;
    }
  });
  const site = urls.find((url) => new URL(url).host === location.host) || urls[0] || location.origin;
  const callback = new URL(site);
  callback.pathname = callback.pathname.replace(/\/$/, "") + "/session";
  return callback.href;
}

const SSOSettings = () => {
  const { t } = useTranslation("dashboard");
  const { values, setSettings } = useContext(SettingContext);
  const [expanded, setExpanded] = useState(false);
  const enabled = values.oidc_enabled === "1";
  return (
    <StyledAccordion disableGutters expanded={expanded} onChange={(_, open) => setExpanded(open)}>
      <AccordionSummary expandIcon={<ExpandMoreRounded />}>
        <FormControlLabel
          onClick={(event) => event.stopPropagation()}
          onKeyDown={(event) => event.stopPropagation()}
          control={
            <StyledCheckbox
              size="small"
              checked={enabled}
              onChange={(_, checked) => {
                setSettings({ oidc_enabled: checked ? "1" : "0" });
                setExpanded(checked);
              }}
            />
          }
          label={t("settings.oidc")}
        />
      </AccordionSummary>
      <AccordionDetails>
        <Stack spacing={2} onInvalid={() => setExpanded(true)}>
          <Typography variant="body2" color="text.secondary" sx={{ overflowWrap: "anywhere" }}>
            {t("settings.oidcCallback", { url: callbackAddress(values.siteURL) })}
          </Typography>
          {[
            ["oidc_client", "clientID", "clientIDDes"],
            ["oidc_secret", "clientSecret", "clientSecretDes"],
            ["oidc_scopes", "scope", "oidcScopesHelp"],
            ["oidc_issuer", "oidcIssuer", "oidcIssuerHelp"],
            ["oidc_name", "logtoName", "logtoNameDes"],
          ].map(([key, label, help]) => (
            <Stack key={key} spacing={0.5} sx={{ minWidth: 0 }}>
              <Typography component="label" htmlFor={key} fontWeight={600} variant="body2">
                {t("settings." + label)}
              </Typography>
              <TextField
                size="small"
                fullWidth
                id={key}
                name={key}
                autoComplete={key === "oidc_secret" ? "new-password" : "off"}
                type={key === "oidc_secret" ? "password" : key === "oidc_issuer" && enabled ? "url" : "text"}
                required={enabled && (key === "oidc_client" || key === "oidc_issuer")}
                slotProps={{
                  htmlInput: { pattern: key === "oidc_issuer" && enabled ? "https://.+" : undefined },
                  formHelperText: { sx: { mx: 0 } },
                }}
                helperText={key === "oidc_secret" ? t("application:delighted.blankSecret") : t("settings." + help)}
                value={values[key] ?? ""}
                onChange={(e) =>
                  setSettings({ [key]: e.target.value, ...(key === "oidc_issuer" ? { oidc_discovery: "" } : {}) })
                }
              />
              {key === "oidc_issuer" && expanded && <DiscoveryDocument />}
            </Stack>
          ))}
          <FormControlLabel
            control={
              <Switch
                checked={values.oidc_signup === "1"}
                onChange={(_, checked) => setSettings({ oidc_signup: checked ? "1" : "0" })}
              />
            }
            label={t("settings.oidcSignup")}
          />
        </Stack>
      </AccordionDetails>
    </StyledAccordion>
  );
};
export default SSOSettings;
