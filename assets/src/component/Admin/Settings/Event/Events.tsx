import { FormControl, FormControlLabel, Switch, Typography } from "@mui/material";
import { useContext } from "react";
import { useTranslation } from "react-i18next";
import SettingForm from "../../../Pages/Setting/SettingForm";
import { NoMarginHelperText, SettingSection, SettingSectionContent } from "../Settings";
import { SettingContext } from "../SettingWrapper";

export default function Events() {
  const { t } = useTranslation("dashboard");
  const { values, setSettings } = useContext(SettingContext);
  return (
    <SettingSection>
      <Typography variant="h6" gutterBottom>
        {t("audit.log")}
      </Typography>
      <SettingSectionContent>
        <SettingForm lgWidth={5}>
          <FormControl fullWidth>
            <FormControlLabel
              control={
                <Switch
                  checked={values.audit_enabled === "1"}
                  onChange={(_, checked) => setSettings({ audit_enabled: checked ? "1" : "0" })}
                />
              }
              label={t("audit.enable")}
            />
            <NoMarginHelperText>{t("audit.description")}</NoMarginHelperText>
          </FormControl>
        </SettingForm>
      </SettingSectionContent>
    </SettingSection>
  );
}
