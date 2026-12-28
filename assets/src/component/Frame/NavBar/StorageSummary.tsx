import ChevronRightRounded from "@mui/icons-material/ChevronRightRounded";
import { Box, LinearProgress, linearProgressClasses, styled, Typography } from "@mui/material";
import { memo, useEffect } from "react";
import { useTranslation } from "react-i18next";
import { Link } from "react-router-dom";
import { useAppDispatch, useAppSelector } from "../../../redux/hooks.ts";
import { updateUserCapacity } from "../../../redux/thunks/filemanager.ts";
import SessionManager from "../../../session";
import { sizeToString } from "../../../util";
import LoadingCircle from "../../Common/LoadingCircle";
import { RadiusFrame } from "../RadiusFrame.tsx";

const StyledBox = styled(RadiusFrame)(({ theme }) => ({
  padding: theme.spacing(1, 2, 1, 2),
}));

const StorageHeaderContainer = styled("div")(() => ({
  display: "flex",
  justifyContent: "space-between",
  alignItems: "center",
}));

const BorderLinearProgress = styled(LinearProgress, { shouldForwardProp: (key) => key !== "warning" })<{
  warning: boolean;
}>(({ theme, warning }) => ({
  height: 8,
  borderRadius: 5,
  [`&.${linearProgressClasses.colorPrimary}`]: {
    backgroundColor: theme.palette.grey[theme.palette.mode === "light" ? 200 : 800],
  },
  [`& .${linearProgressClasses.bar}`]: {
    borderRadius: 5,
    backgroundColor: warning ? theme.palette.warning.main : theme.palette.primary.main,
    "@media (prefers-reduced-motion: reduce)": { transition: "none" },
  },
  marginTop: theme.spacing(1),
}));

const StorageSummary = memo(() => {
  const { t } = useTranslation("application");
  const dispatch = useAppDispatch();
  const accountId = SessionManager.currentLoginOrNull()?.user.id;
  const snapshot = useAppSelector((state) => state.fileManager[0].capacity);
  const capacity = snapshot?.accountId === accountId ? snapshot?.data : undefined;
  const failed = snapshot?.accountId === accountId && snapshot?.status === "failed";
  useEffect(() => {
    if (accountId && snapshot?.accountId !== accountId) dispatch(updateUserCapacity(0, true));
  }, [accountId, dispatch, snapshot]);
  return (
    <Box
      component={Link}
      className="delighted-interactions"
      to="/settings?tab=storage"
      aria-label={t("navbar.storage")}
      sx={{
        display: "block",
        mx: 2,
        color: "inherit",
        textDecoration: "none",
        borderRadius: 1,
        "&:focus-visible": { outline: "2px solid", outlineColor: "primary.main", outlineOffset: 2 },
        "&:is(:hover, :focus-visible) .delighted-surface": { borderColor: "primary.main" },
      }}
    >
      <StyledBox className="delighted-surface" withBorder>
        <StorageHeaderContainer>
          <Typography variant={"subtitle2"}>{t("application:navbar.storage")}</Typography>
          <ChevronRightRounded
            fontSize="small"
            color="action"
            sx={{ transform: (theme) => (theme.direction === "rtl" ? "rotate(180deg)" : undefined) }}
          />
        </StorageHeaderContainer>
        {capacity && (
          <BorderLinearProgress
            warning={capacity.used > capacity.total}
            aria-label={t("application:navbar.storage")}
            aria-valuetext={t("navbar.storageDetail", {
              used: sizeToString(capacity.used),
              total: sizeToString(capacity.total),
            })}
            variant="determinate"
            value={capacity.total > 0 ? Math.max(0, Math.min(100, (capacity.used / capacity.total) * 100)) : 0}
          />
        )}
        {!capacity && !failed ? (
          <LoadingCircle aria-label={t("navbar.storage")} size={20} sx={{ my: 1 }} />
        ) : (
          <Typography variant="caption" color="text.secondary">
            {capacity
              ? `${sizeToString(capacity.used)} / ${sizeToString(capacity.total)}`
              : t("storageUsage.quotaError")}
          </Typography>
        )}
      </StyledBox>
    </Box>
  );
});

export default StorageSummary;
