import { Alert, Box, Button, Stack, styled, Typography, useMediaQuery, useTheme } from "@mui/material";
import { useEffect } from "react";
import { useTranslation } from "react-i18next";
import { Capacity } from "../../../api/user.ts";
import { useAppDispatch, useAppSelector } from "../../../redux/hooks.ts";
import { updateUserCapacity } from "../../../redux/thunks/filemanager.ts";
import { loadSiteConfig } from "../../../redux/thunks/site.ts";
import SessionManager from "../../../session";
import { sizeToString } from "../../../util";
import LoadingCircle from "../../Common/LoadingCircle";
import SettingForm from "./SettingForm.tsx";
import StorageAnalysis from "./StorageAnalysis";
import StorageFiles from "./StorageFiles";

export const StorageBar = styled(Box)(({ theme }) => ({
  height: "10px",
  borderRadius: `${theme.shape.borderRadius}px`,
  width: "100%",
  backgroundColor: theme.palette.grey[theme.palette.mode === "light" ? 200 : 800],
  overflow: "hidden",
}));

export const StoragePart = styled(Box)(() => ({
  transition: "width .6s ease",
  height: "100%",
  fontSize: "12px",
  lineHeight: "20px",
  float: "left",
  "@media (prefers-reduced-motion: reduce)": { transition: "none" },
}));

export const StorageBlock = styled(Box)(() => ({
  display: "inline-block",
  width: "10px",
  height: "10px",
  borderRadius: "50%",
  marginRight: "5px",
}));

export const CapacityBar = ({ capacity, forceRow }: { capacity?: Capacity; forceRow?: boolean }) => {
  const theme = useTheme();
  const isMobile = useMediaQuery(theme.breakpoints.down("md")) && !forceRow;
  const { t } = useTranslation();
  const used = Math.max(0, capacity?.used ?? 0);
  const total = Math.max(0, capacity?.total ?? 0);
  const percent = total ? Math.min((used / total) * 100, 100) : 0;
  const usedLabel = t("vas.used", { size: sizeToString(used) });
  const totalLabel = t("vas.total", { size: sizeToString(total) });
  return (
    <>
      <StorageBar
        role="progressbar"
        aria-label={t("vas.quota")}
        aria-valuenow={Math.round(percent)}
        aria-valuetext={usedLabel + " / " + totalLabel}
      >
        <StoragePart
          sx={{
            backgroundColor: (theme) => theme.palette.warning.light,
            width: `${percent}%`,
          }}
        />
      </StorageBar>
      <Stack
        spacing={isMobile ? 1 : 2}
        direction={isMobile ? "column" : "row"}
        sx={{ mt: 1, flexWrap: "wrap" }}
        useFlexGap
      >
        <Typography variant={"caption"}>
          <StorageBlock
            sx={{
              backgroundColor: (theme) => theme.palette.warning.light,
            }}
          />
          {usedLabel}
        </Typography>
        <Typography variant={"caption"}>
          <StorageBlock
            sx={{
              backgroundColor: (theme) => theme.palette.grey[theme.palette.mode === "light" ? 200 : 800],
            }}
          />
          {totalLabel}
        </Typography>
      </Stack>
    </>
  );
};

export default function StorageSetting() {
  const { t } = useTranslation();
  const dispatch = useAppDispatch();
  const accountId = SessionManager.currentLoginOrNull()?.user.id;
  const snapshot = useAppSelector((state) => state.fileManager[0].capacity);
  const own = snapshot?.accountId === accountId ? snapshot : undefined;
  const capacity = own?.data;

  useEffect(() => {
    if (!accountId) return;
    dispatch(updateUserCapacity(0, true));
    Promise.resolve(dispatch(loadSiteConfig("explorer"))).catch(() => {});
  }, [dispatch, accountId]);

  if (!accountId) return null;
  return (
    <Stack key={accountId} className="delighted-enter delighted-interactions" spacing={2}>
      <SettingForm lgWidth={12} title={t("vas.quota")}>
        <Stack spacing={1.5} mt={1}>
          {capacity ? (
            <CapacityBar capacity={capacity} />
          ) : (
            own?.status !== "failed" && <LoadingCircle aria-label={t("vas.quota")} sx={{ my: 1 }} />
          )}
          {own?.status === "failed" && (
            <Alert
              severity="warning"
              action={<Button onClick={() => dispatch(updateUserCapacity(0))}>{t("uploader.retry")}</Button>}
            >
              {t("storageUsage.quotaError")}
            </Alert>
          )}
          {capacity && capacity.used > capacity.total && (
            <Alert severity="warning">{t("storageUsage.overQuota")}</Alert>
          )}
          <StorageAnalysis accountId={accountId} />
        </Stack>
      </SettingForm>
      <StorageFiles accountId={accountId} />
    </Stack>
  );
}
