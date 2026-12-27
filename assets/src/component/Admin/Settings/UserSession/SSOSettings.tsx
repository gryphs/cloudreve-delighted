import { useContext } from "react";
import { SettingContext } from "../SettingWrapper";
import { TextField, Switch, Stack } from "@mui/material";
import { ExpandMoreRounded } from "@mui/icons-material";
import { Accordion, AccordionDetails, FormControlLabel, styled } from "@mui/material";
import MuiAccordionSummary, { AccordionSummaryProps } from "@mui/material/AccordionSummary";
import { useCallback, useState } from "react";
import { useTranslation } from "react-i18next";
import { StyledCheckbox } from "../../../Common/StyledComponents.tsx";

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

export interface SettingSectionProps {}

const SSOSettings = () => {
  const { values, setSettings } = useContext(SettingContext);
  const toggle = (key: string) => ({
    checked: values[key] === "1",
    onChange: (_: unknown, v: boolean) => setSettings({ [key]: v ? "1" : "0" }),
  });
  return (
    <StyledAccordion disableGutters>
      <AccordionSummary expandIcon={<ExpandMoreRounded />}>
        <FormControlLabel
          control={<StyledCheckbox size="small" {...toggle("oidc_enabled")} />}
          label="OpenID Connect (OIDC)"
        />
      </AccordionSummary>
      <AccordionDetails>
        <Stack spacing={2}>
          {Object.entries({
            oidc_client: "客户端 ID",
            oidc_secret: "客户端密钥",
            oidc_scopes: "Scope",
            oidc_issuer: "发现文档所在的颁发者 URL (Issuer)",
            oidc_name: "登录方式名称",
          }).map(([k, label]) => (
            <TextField
              key={k}
              label={label}
              size="small"
              autoComplete="off"
              type={k === "oidc_secret" ? "password" : "text"}
              helperText={
                k === "oidc_secret"
                  ? "留空保留现有密钥"
                  : k === "oidc_issuer"
                    ? "回调地址 " + location.origin + "/session"
                    : undefined
              }
              value={values[k] ?? ""}
              onChange={(e) => setSettings({ [k]: e.target.value })}
            />
          ))}
          <FormControlLabel control={<Switch {...toggle("oidc_signup")} />} label="允许通过已验证邮箱创建新账号" />
        </Stack>
      </AccordionDetails>
    </StyledAccordion>
  );
};
export default SSOSettings;
