import { Box, FormControl, FormControlLabel, Stack, Switch } from "@mui/material";
import Grid from "@mui/material/Grid";
import { useContext } from "react";
import { useTranslation } from "react-i18next";
import { isTrueVal } from "../../../../session/utils.ts";
import { DenseFilledTextField } from "../../../Common/StyledComponents.tsx";
import SettingForm from "../../../Pages/Setting/SettingForm.tsx";
import { SettingSection, SettingSectionContent, StyledInputAdornment } from "../Settings.tsx";
import { SettingContext } from "../SettingWrapper.tsx";
import GeneralImagePreview from "./GeneralImagePreview.tsx";
import LogoPreview from "./LogoPreview.tsx";
import SiteURLInput from "./SiteURLInput.tsx";

const SiteInformation = () => {
  const { t } = useTranslation("dashboard");
  const { formRef, setSettings, values } = useContext(SettingContext);

  return (
    <Box component={"form"} ref={formRef} onSubmit={(e) => e.preventDefault()}>
      <Stack spacing={5}>
        <SettingSection className="delighted-interactions" role="group" aria-label={t("settings.basicInformation")}>
          <SettingSectionContent>
            <SettingForm title={t("settings.mainTitle")} lgWidth={5}>
              <FormControl fullWidth>
                <DenseFilledTextField
                  fullWidth
                  onChange={(e) => setSettings({ siteName: e.target.value })}
                  value={values.siteName}
                  required
                  inputProps={{ maxLength: 255 }}
                />
              </FormControl>
            </SettingForm>
            <SettingForm title={t("settings.siteDescription")} lgWidth={5}>
              <FormControl fullWidth>
                <DenseFilledTextField
                  fullWidth
                  onChange={(e) => setSettings({ siteDes: e.target.value })}
                  value={values.siteDes}
                  multiline
                  rows={4}
                />
              </FormControl>
            </SettingForm>
            <SettingForm title={t("settings.siteURL")} lgWidth={5}>
              <FormControl fullWidth>
                <SiteURLInput urls={values.siteURL ?? ""} onChange={(v) => setSettings({ siteURL: v })} />
              </FormControl>
            </SettingForm>
            <SettingForm title={t("settings.customFooterHTML")} lgWidth={5}>
              <FormControl fullWidth>
                <DenseFilledTextField
                  fullWidth
                  onChange={(e) => setSettings({ siteScript: e.target.value })}
                  value={values.siteScript}
                  multiline
                  rows={4}
                />
              </FormControl>
            </SettingForm>

            <SettingForm title={t("settings.tosUrl")} lgWidth={5}>
              <FormControl fullWidth>
                <DenseFilledTextField
                  fullWidth
                  onChange={(e) => setSettings({ tos_url: e.target.value })}
                  value={values.tos_url}
                />
              </FormControl>
            </SettingForm>
            <SettingForm title={t("settings.privacyUrl")} lgWidth={5}>
              <FormControl fullWidth>
                <DenseFilledTextField
                  fullWidth
                  onChange={(e) => setSettings({ privacy_policy_url: e.target.value })}
                  value={values.privacy_policy_url}
                />
              </FormControl>
            </SettingForm>
          </SettingSectionContent>
        </SettingSection>
        <SettingSection className="delighted-interactions" role="group" aria-label={t("settings.branding")}>
          <SettingSectionContent>
            <SettingForm
              title={t("settings.logo")}
              lgWidth={5}
              spacing={3}
              secondary={
                <Grid item md={7} xs={12}>
                  <LogoPreview logoDark={values.site_logo} logoLight={values.site_logo_light} />
                </Grid>
              }
            >
              <FormControl fullWidth>
                <DenseFilledTextField
                  fullWidth
                  onChange={(e) => setSettings({ site_logo: e.target.value })}
                  value={values.site_logo}
                  required
                  InputProps={{
                    startAdornment: (
                      <StyledInputAdornment disableTypography position="start">
                        {t("settings.light")}
                      </StyledInputAdornment>
                    ),
                  }}
                />
                <DenseFilledTextField
                  sx={{ mt: 1 }}
                  fullWidth
                  onChange={(e) => setSettings({ site_logo_light: e.target.value })}
                  value={values.site_logo_light}
                  required
                  InputProps={{
                    startAdornment: (
                      <StyledInputAdornment disableTypography position="start">
                        {t("settings.dark")}
                      </StyledInputAdornment>
                    ),
                  }}
                />
              </FormControl>
            </SettingForm>
            <SettingForm
              title={t("settings.smallIcon")}
              lgWidth={5}
              spacing={3}
              secondary={
                <Grid item md={7} xs={12}>
                  <Box sx={{ maxWidth: 160 }}>
                    <GeneralImagePreview src={values.pwa_small_icon} debounce={250} />
                  </Box>
                </Grid>
              }
            >
              <FormControl fullWidth>
                <DenseFilledTextField
                  fullWidth
                  onChange={(e) => setSettings({ pwa_small_icon: e.target.value })}
                  value={values.pwa_small_icon}
                  required
                />
              </FormControl>
            </SettingForm>
            <SettingForm
              title={t("settings.mediumIcon")}
              lgWidth={5}
              spacing={3}
              secondary={
                <Grid item md={7} xs={12}>
                  <Box sx={{ maxWidth: 160 }}>
                    <GeneralImagePreview src={values.pwa_medium_icon} debounce={250} />
                  </Box>
                </Grid>
              }
            >
              <FormControl fullWidth>
                <DenseFilledTextField
                  fullWidth
                  onChange={(e) => setSettings({ pwa_medium_icon: e.target.value })}
                  value={values.pwa_medium_icon}
                  required
                />
              </FormControl>
            </SettingForm>
            <SettingForm
              title={t("settings.largeIcon")}
              lgWidth={5}
              spacing={3}
              secondary={
                <Grid item md={7} xs={12}>
                  <Box sx={{ maxWidth: 160 }}>
                    <GeneralImagePreview src={values.pwa_large_icon} debounce={250} />
                  </Box>
                </Grid>
              }
            >
              <FormControl fullWidth>
                <DenseFilledTextField
                  fullWidth
                  onChange={(e) => setSettings({ pwa_large_icon: e.target.value })}
                  value={values.pwa_large_icon}
                  required
                />
              </FormControl>
            </SettingForm>
          </SettingSectionContent>
        </SettingSection>
        <SettingSection className="delighted-interactions" role="group" aria-label={t("vas.mobileApp")}>
          <SettingSectionContent>
            <SettingForm lgWidth={5}>
              <FormControl fullWidth>
                <FormControlLabel
                  control={
                    <Switch
                      checked={isTrueVal(values.show_app_promotion)}
                      onChange={(e) =>
                        setSettings({
                          show_app_promotion: e.target.checked ? "1" : "0",
                        })
                      }
                    />
                  }
                  label={t("vas.showAppPromotion")}
                />
              </FormControl>
            </SettingForm>
          </SettingSectionContent>
        </SettingSection>
        <SettingSection className="delighted-interactions" role="group" aria-label={t("vas.desktopApp")}>
          <SettingSectionContent>
            <SettingForm lgWidth={5}>
              <FormControl fullWidth>
                <FormControlLabel
                  control={
                    <Switch
                      checked={isTrueVal(values.show_desktop_app_promotion)}
                      onChange={(e) =>
                        setSettings({
                          show_desktop_app_promotion: e.target.checked ? "1" : "0",
                        })
                      }
                    />
                  }
                  label={t("vas.showDesktopAppPromotion")}
                />
              </FormControl>
            </SettingForm>
          </SettingSectionContent>
        </SettingSection>
      </Stack>
    </Box>
  );
};

export default SiteInformation;
