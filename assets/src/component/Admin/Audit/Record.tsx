import React from "react";
import CheckCircleOutlineRounded from "@mui/icons-material/CheckCircleOutlineRounded";
import ErrorOutlineRounded from "@mui/icons-material/ErrorOutlineRounded";
import ScheduleRounded from "@mui/icons-material/ScheduleRounded";
import { Avatar, Box, Chip, Stack, Typography, alpha, darken } from "@mui/material";
import { useTranslation } from "react-i18next";
import { AuditRecord, PublicUser } from "../../../api/activity";
import UserAvatar from "../../Common/User/UserAvatar";
import InPrivate from "../../Icons/InPrivate";

export const mono = { fontFamily: "ui-monospace, SFMono-Regular, Consolas, monospace", fontSize: 12.5 };

export function Status({ record }: { record: AuditRecord }) {
  const { t } = useTranslation("dashboard");
  const failed = "status" in record && !!record.status;
  const pending = "kind" in record && !record.resolved;
  const tone = failed ? "error" : pending ? "warning" : "success";
  const label = "kind" in record ? (pending ? "pending" : "resolved") : failed ? "failed" : "success";
  return (
    <Chip
      size="small"
      icon={failed ? <ErrorOutlineRounded /> : pending ? <ScheduleRounded /> : <CheckCircleOutlineRounded />}
      label={t("audit." + label)}
      sx={(theme) => ({
        bgcolor: alpha(theme.palette[tone].main, theme.palette.mode === "dark" ? 0.18 : 0.1),
        color: theme.palette.mode === "dark" ? theme.palette[tone].light : darken(theme.palette[tone].dark, 0.18),
        height: 24,
        fontWeight: 500,
        fontSize: 12.5,
        "& .MuiChip-icon": { color: "inherit", fontSize: 15, ml: 0.9 },
        "& .MuiChip-label": { pl: 0.75, pr: 1.1 },
      })}
    />
  );
}

export function Person({ user, id }: { user?: PublicUser; id?: number }) {
  const { t } = useTranslation("dashboard");
  const name = user?.nickname || (id ? t("abuseReport.deletedUser") : t("audit.guest"));
  return (
    <Stack direction="row" alignItems="center" gap={1} minWidth={0}>
      {user ? (
        <UserAvatar user={{ ...user, created_at: "" }} sx={{ width: 28, height: 28, fontSize: 14 }} />
      ) : (
        <Avatar sx={{ width: 28, height: 28, bgcolor: "action.selected", color: "text.secondary" }}>
          <InPrivate sx={{ fontSize: 18 }} />
        </Avatar>
      )}
      <Box minWidth={0}>
        <Typography variant="body2" noWrap title={name}>
          {name}
        </Typography>
        {!!id && (
          <Typography variant="caption" display="block" color="text.secondary" noWrap>
            #{id}
          </Typography>
        )}
      </Box>
    </Stack>
  );
}

export function useSubject() {
  const { t } = useTranslation("dashboard");
  return (record: AuditRecord) => {
    if ("kind" in record) {
      return record.kind === "user"
        ? record.target_user?.nickname || t("abuseReport.deletedUser")
        : record.file?.name || t("abuseReport.deletedShare");
    }
    return record.file?.name || (record.target ? "#" + record.target : "");
  };
}
