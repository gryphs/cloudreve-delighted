import Accounts from "../../Pages/Login/Accounts";
import {
  Box,
  Divider,
  IconButton,
  ListItemIcon,
  ListItemText,
  MenuList,
  Popover,
  PopoverProps,
  styled,
  Typography,
  useMediaQuery,
  useTheme,
} from "@mui/material";
import { bindPopover } from "material-ui-popup-state";
import { bindTrigger, usePopupState } from "material-ui-popup-state/hooks";
import { useTranslation } from "react-i18next";
import { useNavigate } from "react-router-dom";
import { GroupPermission } from "../../../api/user.ts";
import { useAppDispatch } from "../../../redux/hooks.ts";
import { signout } from "../../../redux/thunks/session.ts";
import SessionManager from "../../../session";
import { GroupBS } from "../../../session/utils.ts";
import UserAvatar from "../../Common/User/UserAvatar.tsx";
import { SquareMenuItem } from "../../FileManager/ContextMenu/ContextMenu.tsx";
import HomeOutlined from "../../Icons/HomeOutlined.tsx";
import Person from "../../Icons/Person.tsx";
import SettingsOutlined from "../../Icons/SettingsOutlined.tsx";
import SignOut from "../../Icons/SignOut.tsx";
import WrenchSettings from "../../Icons/WrenchSettings.tsx";

const StyledTypography = styled(Typography)(() => ({
  lineHeight: 1,
  overflowWrap: "anywhere",
}));

const UserPopover = ({ open, onClose, ...rest }: PopoverProps) => {
  const user = SessionManager.currentUser();
  const { t } = useTranslation();
  const navigate = useNavigate();
  const dispatch = useAppDispatch();
  const theme = useTheme();
  const isMobile = useMediaQuery(theme.breakpoints.down("sm"));

  if (!user) {
    return null;
  }

  const isAdmin = GroupBS(user).enabled(GroupPermission.is_admin);
  const signOut = () => {
    dispatch(signout());
    onClose?.({}, "backdropClick");
  };
  const goTo = (path: string) => {
    navigate(path);
    onClose?.({}, "backdropClick");
  };

  return (
    <Popover
      open={open}
      onClose={onClose}
      {...rest}
      anchorOrigin={{
        vertical: "bottom",
        horizontal: "right",
      }}
      transformOrigin={{
        vertical: "top",
        horizontal: "right",
      }}
    >
      <Box
        sx={{
          px: "12px",
          py: "10px",
          minWidth: "min(250px, calc(100vw - 32px))",
          display: "flex",
          maxWidth: "300px",
          width: "100%",
          flexDirection: "column",
          gap: "4px",
        }}
      >
        <Box sx={{ display: "flex" }}>
          <StyledTypography paragraph={false} variant={"body2"} fontWeight={600}>
            {user.nickname}
          </StyledTypography>
          <StyledTypography variant={"body2"} paragraph={false} color={"textSecondary"} sx={{ ml: 1 }}>
            {user.group?.name}
          </StyledTypography>
        </Box>
        <StyledTypography variant={"caption"} color={"textSecondary"}>
          {user.email}
        </StyledTypography>
      </Box>
      <Divider />
      <Accounts />
      <Divider />
      <MenuList dense sx={{ mx: 0.5 }}>
        {isAdmin && (
          <SquareMenuItem onClick={() => goTo("/admin/home")}>
            <ListItemIcon>
              <WrenchSettings fontSize={"small"} />
            </ListItemIcon>
            <ListItemText>{t("navbar.dashboard")}</ListItemText>
          </SquareMenuItem>
        )}
        {isMobile && (
          <SquareMenuItem onClick={() => goTo("/settings")}>
            <ListItemIcon>
              <SettingsOutlined fontSize={"small"} />
            </ListItemIcon>
            <ListItemText>{t("navbar.setting")}</ListItemText>
          </SquareMenuItem>
        )}
        <SquareMenuItem onClick={() => goTo(`/profile/${user.id}`)}>
          <ListItemIcon>
            <HomeOutlined fontSize={"small"} />
          </ListItemIcon>
          <ListItemText>{t("navbar.myProfile")}</ListItemText>
        </SquareMenuItem>
        <SquareMenuItem onClick={signOut}>
          <ListItemIcon>
            <SignOut />
          </ListItemIcon>
          <ListItemText>{t("login.logout")}</ListItemText>
        </SquareMenuItem>
      </MenuList>
    </Popover>
  );
};

const UserAction = () => {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const current = SessionManager.currentLoginOrNull();
  const popupState = usePopupState({ variant: "popover", popupId: "user" });
  return (
    <>
      <IconButton
        size={current ? "large" : undefined}
        aria-label={t(current ? "delighted.accountMenu" : "login.signIn")}
        {...(current ? bindTrigger(popupState) : { onClick: () => navigate("/session") })}
      >
        {!current && <Person />}
        {current && <UserAvatar sx={{ width: 30, height: 30 }} user={current.user} />}
      </IconButton>
      <UserPopover {...bindPopover(popupState)} />
    </>
  );
};

export default UserAction;
