import { LoadingButton } from "@mui/lab";
import { Collapse, Grid2, Stack, Typography, styled } from "@mui/material";
import { bindPopover, bindTrigger, usePopupState } from "material-ui-popup-state/hooks";
import { useId, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { sendUpdateUserSetting } from "../../../api/api.ts";
import { UserSettings, ShareLinksInProfileLevel } from "../../../api/user.ts";
import { useAppDispatch } from "../../../redux/hooks.ts";
import SessionManager from "../../../session";
import { DefaultButton, DenseFilledTextField } from "../../Common/StyledComponents.tsx";
import TimeBadge from "../../Common/TimeBadge.tsx";
import CaretDown from "../../Icons/CaretDown.tsx";
import AvatarSetting from "./AvatarSetting.tsx";
import ProfileSettingPopover, { useProfileSettingSummary } from "./ProfileSettingPopover.tsx";
import SettingForm from "./SettingForm.tsx";

export interface ProfileSettingProps {
  setting: UserSettings;
  setSetting: (setting: UserSettings) => void;
}

const ProfileField = styled(DenseFilledTextField)(({ theme }) => ({
  "& .MuiOutlinedInput-input": { paddingBlock: theme.spacing(1.25) },
  "& .MuiFormHelperText-root": { marginTop: theme.spacing(0.5), lineHeight: 1.55, overflowWrap: "anywhere" },
}));

const ProfileDropButton = styled(DefaultButton)(({ theme }) => ({
  color: theme.palette.text.secondary,
  minWidth: 0,
  minHeight: 24,
  maxWidth: "100%",
  ...theme.typography.body2,
  lineHeight: 1.5,
  textAlign: "start",
  overflowWrap: "anywhere",
  borderRadius: "4px",
  padding: "0px 4px",
  position: "relative",
  insetInlineStart: "-4px",
  "& .MuiButton-endIcon > .MuiSvgIcon-root": { fontSize: theme.typography.pxToRem(12) },
}));

const ProfileSetting = ({ setting, setSetting }: ProfileSettingProps) => {
  const { t } = useTranslation();
  const dispatch = useAppDispatch();
  const fieldId = useId();
  const emailId = `${fieldId}-email`;
  const nicknameId = `${fieldId}-nickname`;
  const nickRef = useRef<HTMLInputElement>(null);

  const user = SessionManager.currentLoginOrNull();
  const [nick, setNick] = useState(user?.user.nickname);
  const [nickLoading, setNickLoading] = useState(false);
  const [profileSettingLoading, setProfileSettingLoading] = useState(false);

  const profileSettingPopup = usePopupState({
    variant: "popover",
    popupId: "profileSetting",
  });

  const profileSettingSummary = useProfileSettingSummary(setting.share_links_in_profile);

  const onClick = () => {
    // Validate input length
    if (nickRef.current && nickRef.current.checkValidity()) {
      setNickLoading(true);
      dispatch(sendUpdateUserSetting({ nick }))
        .then(() => {
          if (user?.user) {
            SessionManager.updateUserIfExist({
              ...user?.user,
              nickname: nick ?? "",
            });
          }
        })
        .finally(() => {
          setNickLoading(false);
        });
    } else {
      // Input is invalid, show validation errors
      nickRef.current?.reportValidity();
    }
  };

  const onProfileSettingChange = (value: ShareLinksInProfileLevel) => {
    setProfileSettingLoading(true);
    dispatch(sendUpdateUserSetting({ share_links_in_profile: value }))
      .then(() => {
        setSetting({
          ...setting,
          share_links_in_profile: value,
        });
        profileSettingPopup.close();
      })
      .finally(() => {
        setProfileSettingLoading(false);
      });
  };

  return (
    <Grid2 container spacing={{ xs: 3, md: 4 }} direction={{ xs: "column", md: "row-reverse" }} sx={{ maxWidth: 840 }}>
      <Grid2 size={{ xs: 12, md: 4 }}>{user && <AvatarSetting user={user.user} />}</Grid2>
      <Grid2 size={{ xs: 12, md: 8 }}>
        <Stack spacing={3}>
          <SettingForm lgWidth={12} title={<label htmlFor={emailId}>{t("login.email")}</label>}>
            <ProfileField id={emailId} disabled fullWidth value={user?.user.email} />
          </SettingForm>
          <SettingForm lgWidth={12} title={<label htmlFor={nicknameId}>{t("setting.nickname")}</label>}>
            <ProfileField
              id={nicknameId}
              fullWidth
              onChange={(e) => setNick(e.target.value)}
              value={nick}
              required
              inputProps={{ maxLength: 255 }}
              helperText={t("setting.nickNameDes")}
              inputRef={nickRef}
            />
            <Collapse in={nick != user?.user.nickname}>
              <LoadingButton variant="contained" onClick={onClick} loading={nickLoading} sx={{ mt: 1 }}>
                <span>{t("fileManager.save")}</span>
              </LoadingButton>
            </Collapse>
          </SettingForm>
          <Grid2 container columnSpacing={{ xs: 2, md: 4 }} rowSpacing={{ xs: 2, sm: 3 }}>
            <SettingForm title={t("setting.uid")} noContainer lgWidth={6}>
              <Typography variant="body2" color="text.secondary">
                {user?.user.id}
              </Typography>
            </SettingForm>
            <SettingForm title={t("setting.regTime")} noContainer lgWidth={6}>
              <Typography variant="body2" color="text.secondary">
                <TimeBadge datetime={user?.user.created_at} variant="inherit" />
              </Typography>
            </SettingForm>
            <SettingForm title={t("setting.group")} noContainer lgWidth={6}>
              <Typography variant="body2" color="text.secondary" sx={{ overflowWrap: "anywhere" }}>
                {user?.user.group?.name}
              </Typography>
            </SettingForm>
            <SettingForm title={t("setting.profilePage")} noContainer lgWidth={6}>
              <ProfileDropButton
                size="small"
                {...bindTrigger(profileSettingPopup)}
                endIcon={<CaretDown />}
                disabled={profileSettingLoading}
              >
                {profileSettingSummary}
              </ProfileDropButton>
              <ProfileSettingPopover
                currentValue={setting.share_links_in_profile}
                onValueChange={onProfileSettingChange}
                {...bindPopover(profileSettingPopup)}
              />
            </SettingForm>
          </Grid2>
        </Stack>
      </Grid2>
    </Grid2>
  );
};

export default ProfileSetting;
