import ChevronRightRounded from "@mui/icons-material/ChevronRightRounded";
import FolderSpecialOutlined from "@mui/icons-material/FolderSpecialOutlined";
import LockOutlined from "@mui/icons-material/LockOutlined";
import { Box, Button, ButtonBase, Stack, Typography } from "@mui/material";
import { useCallback, useId } from "react";
import { useTranslation } from "react-i18next";
import { Link } from "react-router-dom";
import { FileType } from "../../../api/explorer";
import { getReceivedShares, ReceivedShare } from "../../../api/workspace";
import { useAppDispatch } from "../../../redux/hooks";
import { grantsView, permissionsForMask } from "../../../util/shareAccess";
import { Filesystem } from "../../../util/uri";
import TimeBadge from "../../Common/TimeBadge";
import FileTypeIcon from "../../FileManager/Explorer/FileTypeIcon";
import { useWorkspacePage } from "./useWorkspacePage";
import WorkspacePanel from "./WorkspacePanel";

export default function ReceivedShares({ accountId }: { accountId: string }) {
  const { t } = useTranslation();
  const dispatch = useAppDispatch();
  const fetchPage = useCallback(
    async (query: string, token: string | undefined, signal: AbortSignal) => {
      const { shares, pagination } = await dispatch(getReceivedShares(query, token, signal));
      const rows = shares.filter(
        (share) =>
          share.id &&
          share.owner?.id &&
          share.owner.id !== accountId &&
          grantsView(share.access_mask) &&
          (share.via === "user" || share.via === "group") &&
          !(query && share.password_protected),
      );
      return { rows, pagination };
    },
    [accountId, dispatch],
  );
  const { rows, paging } = useWorkspacePage(accountId, fetchPage);
  const shortcutPath = new URLSearchParams({ path: `cloudreve://${Filesystem.shared_with_me}` });

  return (
    <WorkspacePanel
      view="shared"
      paging={paging}
      hasRows={!!rows.length}
      actions={
        <Button
          component={Link}
          to={`/home?${shortcutPath}`}
          startIcon={<FolderSpecialOutlined />}
          sx={{ ml: "auto", textTransform: "none" }}
        >
          {t("workspace.savedShortcuts")}
        </Button>
      }
    >
      <Typography variant="body2" color="text.secondary" sx={{ pb: 1.5 }}>
        {t("workspace.sharedHint")}
      </Typography>
      {rows.length > 0 && (
        <Box component="ul" sx={{ p: 0, m: 0 }}>
          {rows.map((share) => (
            <ReceivedShareRow key={share.id} share={share} />
          ))}
        </Box>
      )}
    </WorkspacePanel>
  );
}

function ReceivedShareRow({ share }: { share: ReceivedShare }) {
  const { t } = useTranslation();
  const rowId = useId();
  const locked = share.password_protected;
  const name = locked ? t("workspace.protectedShare") : share.name || t("share.sharedFiles");
  const owner = t("share.somebodyShare", { name: share.owner.nickname });
  const access = permissionsForMask(share.access_mask)
    .map((right) => t(right === "comment" ? "discussion.comment" : `delighted.${right}`))
    .join(" · ");

  return (
    <Box component="li" sx={{ listStyle: "none", borderTop: 1, borderColor: "divider" }}>
      {/* /s/ is a server redirect. Only follow it when the user explicitly opens the link. */}
      <ButtonBase
        component="a"
        href={`/s/${encodeURIComponent(share.id)}`}
        aria-label={`${t("fileManager.open")} ${name} · ${owner}`}
        aria-describedby={`${rowId}-access ${rowId}-date`}
        sx={{
          display: "grid",
          gridTemplateColumns: "28px minmax(0, 1.5fr) minmax(0, 1fr) minmax(0, 1fr) auto",
          gridTemplateAreas: '"icon name access date open"',
          alignItems: "center",
          width: "100%",
          py: 1.5,
          px: 0.5,
          gap: 1.5,
          borderRadius: 1,
          textAlign: "start",
          "&:hover": { bgcolor: "action.hover" },
          "&.Mui-focusVisible": { outline: "2px solid", outlineColor: "primary.main", outlineOffset: -2 },
          "@container (max-width: 700px)": {
            gridTemplateColumns: "24px minmax(0, 1fr) auto",
            gridTemplateAreas: '"icon name open" ". access open" ". date open"',
            columnGap: 1,
            rowGap: 0.5,
          },
        }}
      >
        <Box sx={{ gridArea: "icon", display: "flex" }}>
          {locked ? (
            <LockOutlined color="action" />
          ) : (
            <FileTypeIcon name={name} fileType={share.source_type ?? FileType.file} />
          )}
        </Box>
        <Stack sx={{ gridArea: "name", minWidth: 0 }}>
          <Typography variant="body2" fontWeight={500} title={name} noWrap>
            {name}
          </Typography>
          <Typography variant="body2" color="text.secondary" title={owner} noWrap>
            {owner}
          </Typography>
        </Stack>
        <Stack
          id={`${rowId}-access`}
          sx={{
            gridArea: "access",
            overflowWrap: "anywhere",
            "@container (max-width: 700px)": { flexDirection: "row", flexWrap: "wrap", columnGap: 1 },
          }}
        >
          <Typography variant="body2">
            {t(share.via === "user" ? "workspace.viaUser" : "workspace.viaGroup")}
          </Typography>
          <Typography variant="body2" color="text.secondary">
            {access}
          </Typography>
          {!locked && !!share.price && (
            <Typography variant="caption" color="text.secondary">
              {t("delighted.amount", { count: share.price })}
            </Typography>
          )}
        </Stack>
        <Stack id={`${rowId}-date`} sx={{ gridArea: "date", color: "text.secondary", typography: "caption" }}>
          <span>
            {t("workspace.sharedAt")} · <TimeBadge datetime={share.created_at} variant="inherit" />
          </span>
          {share.expires && (
            <span>
              {t("fileManager.expires")} · <TimeBadge datetime={share.expires} variant="inherit" />
            </span>
          )}
        </Stack>
        <ChevronRightRounded color="action" sx={{ gridArea: "open" }} />
      </ButtonBase>
    </Box>
  );
}
