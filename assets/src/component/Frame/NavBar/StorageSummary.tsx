import { LinearProgress, linearProgressClasses, Skeleton, styled, Typography } from "@mui/material";
import { memo, useEffect } from "react";
import { useTranslation } from "react-i18next";
import { useAppDispatch, useAppSelector } from "../../../redux/hooks.ts";
import { updateUserCapacity } from "../../../redux/thunks/filemanager.ts";
import SessionManager from "../../../session";
import { sizeToString } from "../../../util";
import { RadiusFrame } from "../RadiusFrame.tsx";

const StyledBox = styled(RadiusFrame)(({ theme }) => ({
  padding: theme.spacing(1, 2, 1, 2),
  margin: theme.spacing(0, 2, 0, 2),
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
  },
  marginTop: theme.spacing(1),
}));

const StorageSummary = memo(() => {
  const { t } = useTranslation("application");
  const dispatch = useAppDispatch();
  const accountId = SessionManager.currentLoginOrNull()?.user.id;
  const snapshot = useAppSelector((state) => state.fileManager[0].capacity);
  const capacity = snapshot?.accountId === accountId ? snapshot?.data : undefined;
  useEffect(() => {
    if (accountId && snapshot?.accountId !== accountId) dispatch(updateUserCapacity(0, true));
  }, [accountId, dispatch, snapshot]);
  return (
    <StyledBox withBorder>
      <StorageHeaderContainer>
        <Typography variant={"subtitle2"}>{t("application:navbar.storage")}</Typography>
      </StorageHeaderContainer>
      {capacity && (
        <BorderLinearProgress
          warning={capacity.used > capacity.total}
          aria-label={t("application:navbar.storage")}
          variant="determinate"
          value={capacity.total > 0 ? Math.max(0, Math.min(100, (capacity.used / capacity.total) * 100)) : 0}
        />
      )}
      {!capacity && <Skeleton sx={{ mt: 1, height: 8 }} variant="rounded" />}
      <Typography variant={"caption"} color={"text.secondary"}>
        {capacity ? (
          `${sizeToString(capacity.used)} / ${sizeToString(capacity.total)}`
        ) : (
          <Skeleton sx={{ width: "50%" }} variant="text" />
        )}
      </Typography>
    </StyledBox>
  );
});

export default StorageSummary;
