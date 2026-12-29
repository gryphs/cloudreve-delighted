import PersonOutline from "@mui/icons-material/PersonOutline";
import StorageOutlined from "@mui/icons-material/StorageOutlined";
import { Box, Container } from "@mui/material";
import { useQueryState } from "nuqs";
import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { CSSTransition, SwitchTransition } from "react-transition-group";
import { getUserSettings } from "../../../api/api.ts";
import { UserSettings } from "../../../api/user.ts";
import { useAppDispatch } from "../../../redux/hooks.ts";
import { loadSiteConfig } from "../../../redux/thunks/site.ts";
import FacebookCircularProgress from "../../Common/CircularProgress.tsx";
import ResponsiveTabs, { Tab } from "../../Common/ResponsiveTabs.tsx";
import EditSetting from "../../Icons/EditSetting.tsx";
import LockClosedOutlined from "../../Icons/LockClosedOutlined.tsx";
import PageContainer from "../PageContainer.tsx";
import PageHeader, { PageTabQuery } from "../PageHeader.tsx";
import PreferenceSetting from "./PreferenceSetting.tsx";
import ProfileSetting from "./ProfileSetting.tsx";
import SecuritySetting from "./Security/SecuritySetting.tsx";
import StorageSetting from "./StorageSetting.tsx";

export enum SettingPageTab {
  Profile = "profile",
  Preference = "preference",
  Security = "security",
  Storage = "storage",
}

const Setting = () => {
  const { t } = useTranslation();
  const dispatch = useAppDispatch();
  const [requestedTab, setTab] = useQueryState(PageTabQuery);
  const [loading, setLoading] = useState(true);
  const [setting, setSetting] = useState<UserSettings | undefined>(undefined);
  const storage = requestedTab === SettingPageTab.Storage;

  useEffect(() => {
    if (storage || setting) return;
    let active = true;
    setLoading(true);
    dispatch(loadSiteConfig("login"));
    dispatch(getUserSettings())
      .then((res) => {
        if (active) {
          setSetting(res);
          setLoading(false);
        }
      })
      .catch(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [dispatch, setting, storage]);

  const tabs: Tab<SettingPageTab>[] = useMemo(() => {
    const res = [];
    res.push(
      ...[
        {
          label: t("application:setting.profile"),
          value: SettingPageTab.Profile,
          icon: <PersonOutline />,
        },
        {
          label: t("application:setting.preference"),
          value: SettingPageTab.Preference,
          icon: <EditSetting />,
        },
        {
          label: t("application:setting.security"),
          value: SettingPageTab.Security,
          icon: <LockClosedOutlined />,
        },
        {
          label: t("application:navbar.storage"),
          value: SettingPageTab.Storage,
          icon: <StorageOutlined />,
        },
      ],
    );
    return res;
  }, [t]);
  const tab = tabs.find(({ value }) => value === requestedTab)?.value ?? SettingPageTab.Profile;

  return (
    <PageContainer>
      <Container className="delighted-interactions" maxWidth="lg">
        <PageHeader title={t("application:navbar.setting")} />
        <Box
          sx={{
            "& .MuiTab-root": {
              typography: "body2",
              minHeight: 44,
              fontWeight: 600,
              lineHeight: 1.5,
              "&.Mui-selected": { flexShrink: { xs: 1, sm: 0 }, overflowWrap: "anywhere", textAlign: "start" },
            },
            "& .MuiTab-root > .MuiTab-iconWrapper": { mr: 0.75 },
          }}
        >
          <ResponsiveTabs value={tab} onChange={(_e, newValue) => setTab(newValue)} tabs={tabs} />
        </Box>
        <SwitchTransition>
          <CSSTransition
            addEndListener={(node, done) => node.addEventListener("transitionend", done, false)}
            classNames="fade"
            key={`${!storage && loading}`}
          >
            <Box>
              {storage && (
                <Box sx={{ mt: { xs: 2.5, sm: 3 } }}>
                  <StorageSetting />
                </Box>
              )}
              {!storage && loading && (
                <Box
                  sx={{
                    pt: 20,
                    height: "100%",
                    display: "flex",
                    justifyContent: "center",
                    alignItems: "center",
                  }}
                >
                  <FacebookCircularProgress />
                </Box>
              )}
              {!storage && !loading && setting && (
                <Box
                  sx={{
                    mt: { xs: 2.5, sm: 3 },
                  }}
                >
                  {tab === SettingPageTab.Profile && <ProfileSetting setting={setting} setSetting={setSetting} />}
                  {tab == SettingPageTab.Preference && <PreferenceSetting setting={setting} setSetting={setSetting} />}
                  {tab == SettingPageTab.Security && <SecuritySetting setting={setting} setSetting={setSetting} />}
                </Box>
              )}
            </Box>
          </CSSTransition>
        </SwitchTransition>
      </Container>
    </PageContainer>
  );
};

export default Setting;
