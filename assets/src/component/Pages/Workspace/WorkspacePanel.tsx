import ClearRounded from "@mui/icons-material/ClearRounded";
import ForumOutlined from "@mui/icons-material/ForumOutlined";
import HistoryRounded from "@mui/icons-material/HistoryRounded";
import PeopleOutlineRounded from "@mui/icons-material/PeopleOutlineRounded";
import RefreshRounded from "@mui/icons-material/RefreshRounded";
import SearchOffRounded from "@mui/icons-material/SearchOffRounded";
import SearchRounded from "@mui/icons-material/SearchRounded";
import StarOutlineRounded from "@mui/icons-material/StarOutlineRounded";
import StorageOutlined from "@mui/icons-material/StorageOutlined";
import {
  Alert,
  Box,
  Button,
  IconButton,
  InputAdornment,
  LinearProgress,
  Stack,
  TextField,
  Tooltip,
  Typography,
} from "@mui/material";
import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Link } from "react-router-dom";
import type { StorageView, WorkspaceView } from "../../../api/workspace";
import type { WorkspacePaging } from "./useWorkspacePage";

export type WorkspaceTab = WorkspaceView | "shared";

interface WorkspacePanelProps {
  view: WorkspaceTab | StorageView;
  paging: WorkspacePaging;
  busy?: boolean;
  hasRows: boolean;
  actions?: ReactNode;
  children: ReactNode;
}

const emptyViews = {
  recent: { icon: HistoryRounded, title: "emptyRecent", hint: "emptyRecentHint" },
  starred: { icon: StarOutlineRounded, title: "emptyStarred", hint: "emptyStarredHint" },
  shared: { icon: PeopleOutlineRounded, title: "emptyShared", hint: "emptySharedHint" },
  reviews: { icon: ForumOutlined, title: "emptyReviews", hint: "emptyReviewsHint" },
  largest: { icon: StorageOutlined, title: "emptyLargest", hint: "emptyLargestHint" },
  versions: { icon: HistoryRounded, title: "emptyVersions", hint: "emptyVersionsHint" },
};

export default function WorkspacePanel({
  view,
  paging,
  busy = false,
  hasRows,
  actions,
  children,
}: WorkspacePanelProps) {
  const { t } = useTranslation();
  const { query, status, next, search, refresh, loadMore, retry } = paging;
  const disabled = status === "loading" || busy;
  const empty = emptyViews[view];
  const storage = view === "largest" || view === "versions";
  const section = storage ? "storageUsage" : "workspace";
  const EmptyIcon = query.trim() ? SearchOffRounded : empty.icon;
  return (
    <Box id="workspace-panel" role="tabpanel" aria-labelledby={`workspace-${view}`} aria-busy={disabled}>
      <Stack direction="row" gap={1} alignItems="center" flexWrap="wrap" my={2}>
        <TextField
          type="text"
          placeholder={t("workspace.filter")}
          size="small"
          value={query}
          disabled={busy}
          onChange={(e) => search(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Escape" && !e.nativeEvent.isComposing) search("");
          }}
          sx={{ flex: "1 1 190px", maxWidth: 360, minWidth: 0 }}
          slotProps={{
            htmlInput: { "aria-label": t("workspace.filter"), maxLength: 255, autoComplete: "off" },
            input: {
              startAdornment: (
                <InputAdornment position="start">
                  <SearchRounded fontSize="small" />
                </InputAdornment>
              ),
              endAdornment: query && (
                <InputAdornment position="end">
                  <IconButton
                    size="small"
                    edge="end"
                    aria-label={t("workspace.clearFilter")}
                    onClick={() => search("")}
                  >
                    <ClearRounded fontSize="small" />
                  </IconButton>
                </InputAdornment>
              ),
            },
          }}
        />
        <Tooltip title={t("fileManager.refresh")}>
          <span>
            <IconButton aria-label={t("fileManager.refresh")} disabled={disabled} onClick={refresh}>
              <RefreshRounded />
            </IconButton>
          </span>
        </Tooltip>
        {actions}
      </Stack>
      <Box height={4}>
        {disabled && <LinearProgress aria-label={t(storage ? "navbar.storage" : "workspace.title")} />}
      </Box>
      {children}
      {status === "failed" && (
        <Alert severity="error" action={<Button onClick={retry}>{t("uploader.retry")}</Button>}>
          {t(`${section}.loadError`)}
        </Alert>
      )}
      {status === "ready" && next && (
        <Box textAlign="center" py={2}>
          <Button disabled={disabled} variant="outlined" onClick={loadMore}>
            {t("navbar.loadMore")}
          </Button>
        </Box>
      )}
      {status === "ready" && !hasRows && !next && (
        <Stack role="status" alignItems="center" py={6} gap={1.5} color="text.secondary" textAlign="center">
          <EmptyIcon fontSize="large" />
          <Typography variant="h6" color="text.primary">
            {t(query.trim() ? "workspace.noMatches" : `${section}.${empty.title}`)}
          </Typography>
          {query.trim() ? (
            <Button onClick={() => search("")}>{t("workspace.clearFilter")}</Button>
          ) : (
            <>
              <Typography variant="body2" maxWidth={420}>
                {t(`${section}.${empty.hint}`)}
              </Typography>
              {view !== "shared" && (
                <Button component={Link} to="/home" variant="outlined">
                  {t("navbar.myFiles")}
                </Button>
              )}
            </>
          )}
        </Stack>
      )}
    </Box>
  );
}
