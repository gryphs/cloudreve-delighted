import { Box, FormControl, FormControlLabel, Switch } from "@mui/material";
import { useCallback, useContext, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { GroupEnt } from "../../../../api/dashboard";
import { GroupPermission } from "../../../../api/user";
import Boolset from "../../../../util/boolset";
import SettingForm from "../../../Pages/Setting/SettingForm";
import { SettingSection, SettingSectionContent } from "../../Settings/Settings";
import { AnonymousGroupID } from "../GroupRow";
import { GroupSettingContext } from "./GroupSettingWrapper";

const ShareSection = () => {
  const { t } = useTranslation("dashboard");
  const { values, setGroup } = useContext(GroupSettingContext);

  const permission = useMemo(() => {
    return new Boolset(values.permissions ?? "");
  }, [values.permissions]);

  const onAllowCreateShareLinkChange = useCallback(
    (e: React.ChangeEvent<HTMLInputElement>) => {
      setGroup((p: GroupEnt) => ({
        ...p,
        permissions: new Boolset(p.permissions).set(GroupPermission.share, e.target.checked).toString(),
      }));
    },
    [setGroup],
  );

  const onShareDownloadChange = useCallback(
    (e: React.ChangeEvent<HTMLInputElement>) => {
      setGroup((p: GroupEnt) => ({
        ...p,
        permissions: new Boolset(p.permissions).set(GroupPermission.share_download, e.target.checked).toString(),
      }));
    },
    [setGroup],
  );

  return (
    <SettingSection className="delighted-interactions" role="group" aria-label={t("group.share")}>
      <SettingSectionContent>
        {values?.id != AnonymousGroupID && (
          <SettingForm lgWidth={5}>
            <FormControl fullWidth>
              <FormControlLabel
                control={
                  <Switch checked={permission.enabled(GroupPermission.share)} onChange={onAllowCreateShareLinkChange} />
                }
                label={t("group.allowCreateShareLink")}
              />
            </FormControl>
          </SettingForm>
        )}

        <SettingForm lgWidth={5}>
          <FormControl fullWidth>
            <FormControlLabel
              control={
                <Switch checked={permission.enabled(GroupPermission.share_download)} onChange={onShareDownloadChange} />
              }
              label={t("group.allowDownloadShare")}
            />
          </FormControl>
        </SettingForm>

        <SettingForm lgWidth={5}>
          <FormControlLabel
            control={
              <Switch
                checked={!!values.settings?.free_shares}
                onChange={(e) =>
                  setGroup((p) => ({ ...p, settings: { ...p.settings, free_shares: e.target.checked } }))
                }
              />
            }
            label={t("group.shareFree")}
          />
        </SettingForm>
        {values.id !== AnonymousGroupID && (
          <SettingForm lgWidth={5}>
            <FormControlLabel
              control={
                <Switch
                  checked={!values.settings?.restrict_guests}
                  onChange={(e) =>
                    setGroup((p) => ({ ...p, settings: { ...p.settings, restrict_guests: !e.target.checked } }))
                  }
                />
              }
              label={t("group.esclateAnonymity")}
            />
          </SettingForm>
        )}
      </SettingSectionContent>
    </SettingSection>
  );
};

export default ShareSection;
