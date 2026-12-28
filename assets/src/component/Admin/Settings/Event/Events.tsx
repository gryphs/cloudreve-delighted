import { FormControl, FormControlLabel, Switch } from "@mui/material";
import { useContext } from "react";
import { useTranslation } from "react-i18next";
import SettingForm from "../../../Pages/Setting/SettingForm";
import { SettingSection, SettingSectionContent } from "../Settings";
import { SettingContext } from "../SettingWrapper";

export default function Events() {
  const { t } = useTranslation("dashboard");
  const { values, setSettings } = useContext(SettingContext);
  return (
    <SettingSection className="delighted-interactions" role="group" aria-label={t("audit.log")}>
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
          </FormControl>
        </SettingForm>
      </SettingSectionContent>
    </SettingSection>
  );
}
