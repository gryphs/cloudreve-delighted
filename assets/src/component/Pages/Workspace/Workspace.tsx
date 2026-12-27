import ClearRounded from "@mui/icons-material/ClearRounded";
import HistoryRounded from "@mui/icons-material/HistoryRounded";
import HistoryToggleOffRounded from "@mui/icons-material/HistoryToggleOffRounded";
import LockOutlined from "@mui/icons-material/LockOutlined";
import RefreshRounded from "@mui/icons-material/RefreshRounded";
import SearchOffRounded from "@mui/icons-material/SearchOffRounded";
import SearchRounded from "@mui/icons-material/SearchRounded";
import StarOutlineRounded from "@mui/icons-material/StarOutlineRounded";
import StarRounded from "@mui/icons-material/StarRounded";
import {
  Alert,
  Box,
  Button,
  Checkbox,
  Container,
  IconButton,
  InputAdornment,
  LinearProgress,
  Stack,
  Tab,
  Tabs,
  TextField,
  Tooltip,
  Typography,
} from "@mui/material";
import { useEffect } from "react";
import { useTranslation } from "react-i18next";
import { Link, Navigate, useSearchParams } from "react-router-dom";
import type { WorkspaceView } from "../../../api/workspace.ts";
import { useAppDispatch } from "../../../redux/hooks.ts";
import { loadSiteConfig } from "../../../redux/thunks/site.ts";
import PageTitle from "../../../router/PageTitle.tsx";
import SessionManager from "../../../session";
import { maxWorkspaceSelection, toggleStarValue } from "../../../util/workspace.ts";
import PageContainer from "../PageContainer.tsx";
import { useWorkspace } from "./useWorkspace.ts";
import WorkspaceRow from "./WorkspaceRow.tsx";

const views = [
  { value: "recent", icon: <HistoryRounded fontSize="small" /> },
  { value: "starred", icon: <StarOutlineRounded fontSize="small" /> },
] as const;

export function Workspace() {
  const { t } = useTranslation();
  const [params, setParams] = useSearchParams();
  const view = views.find(({ value }) => value === params.get("view"))?.value ?? "recent";
  const accountId = SessionManager.currentLoginOrNull()?.user.id;
  const dispatch = useAppDispatch();

  useEffect(() => {
    // Load the same file icons and viewer choices on a direct visit as on /home.
    if (accountId) {
      // The request handler reports failures. Cached icons remain usable.
      Promise.resolve(dispatch(loadSiteConfig("explorer"))).catch(() => {});
    }
  }, [dispatch, accountId]);

  if (!accountId) {
    const redirect = view === "recent" ? "/workspace" : `/workspace?view=${view}`;
    return <Navigate replace to={`/session?redirect=${encodeURIComponent(redirect)}`} />;
  }

  return (
    <PageContainer>
      <PageTitle title={t("workspace.title")} />
      <Container maxWidth="lg" sx={{ containerType: "inline-size", my: { xs: -2, sm: -1 } }}>
        <Typography variant="h4" component="h1" sx={{ fontWeight: 600, fontSize: { xs: 24, sm: 30 }, mb: 1 }}>
          {t("workspace.title")}
        </Typography>
        <Tabs
          value={view}
          onChange={(_, value: WorkspaceView) => setParams(value === "recent" ? {} : { view: value })}
          aria-label={t("workspace.title")}
          variant="scrollable"
          scrollButtons="auto"
          sx={{ borderBottom: 1, borderColor: "divider", "& .MuiTab-root": { minHeight: 48, px: 2 } }}
        >
          {views.map(({ value, icon }) => (
            <Tab
              key={value}
              id={`workspace-${value}`}
              aria-controls="workspace-panel"
              value={value}
              icon={icon}
              iconPosition="start"
              label={t(`workspace.${value}`)}
            />
          ))}
        </Tabs>
        <WorkspaceFiles key={`${accountId}/${view}`} accountId={accountId} view={view} />
      </Container>
    </PageContainer>
  );
}

function WorkspaceFiles({ accountId, view }: { accountId: string; view: WorkspaceView }) {
  const { t } = useTranslation();
  const {
    files,
    selected,
    chosen,
    allSelected,
    toggle,
    toggleAll,
    status,
    busy,
    next,
    query,
    unavailable,
    search,
    refresh,
    loadMore,
    retry,
    open,
    change,
  } = useWorkspace(view, accountId);
  const loading = status === "loading";
  const disabled = loading || busy;
  const recent = view === "recent";
  const addStar = toggleStarValue(chosen);
  const selectLabel =
    files.length > maxWorkspaceSelection
      ? t("workspace.maxSelection", { max: maxWorkspaceSelection })
      : t("workspace.selectLoaded");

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
        {recent && !query.trim() && !chosen.length && (files.length > 0 || !!next) && (
          <Button
            startIcon={<HistoryToggleOffRounded />}
            onClick={() => change("clear")}
            disabled={disabled}
            color="inherit"
            sx={{ ml: "auto", color: "text.secondary" }}
          >
            {t("workspace.clearRecent")}
          </Button>
        )}
      </Stack>
      <Box height={4}>{disabled && <LinearProgress aria-label={t("workspace.title")} />}</Box>
      {unavailable && (
        <Alert severity="warning" action={<Button onClick={refresh}>{t("fileManager.refresh")}</Button>}>
          {t("workspace.unavailable")}
        </Alert>
      )}
      {files.length > 0 && (
        <>
          <Stack
            direction="row"
            alignItems="center"
            flexWrap="wrap"
            columnGap={1}
            sx={{
              py: 0.5,
              borderBottom: 1,
              borderColor: "divider",
              bgcolor: chosen.length ? "action.selected" : undefined,
            }}
          >
            <Tooltip title={disabled ? "" : selectLabel}>
              <Checkbox
                size="small"
                disabled={disabled}
                checked={allSelected}
                indeterminate={!!chosen.length && !allSelected}
                inputProps={{ "aria-label": selectLabel }}
                onChange={toggleAll}
              />
            </Tooltip>
            {chosen.length ? (
              <>
                <Typography variant="body2" role="status">
                  {t("navbar.objectsSelected", { num: chosen.length })}
                </Typography>
                <Button
                  disabled={disabled}
                  onClick={() => change("star")}
                  startIcon={addStar ? <StarOutlineRounded /> : <StarRounded />}
                >
                  {t(addStar ? "workspace.addStar" : "workspace.removeStar")}
                </Button>
                {recent && (
                  <Button disabled={disabled} onClick={() => change("remove")} startIcon={<HistoryToggleOffRounded />}>
                    {t("workspace.removeRecent")}
                  </Button>
                )}
              </>
            ) : (
              <Stack direction="row" alignItems="center" gap={0.75} color="text.secondary" flex={1}>
                <LockOutlined sx={{ fontSize: 16 }} />
                <Typography variant="body2">{t(recent ? "workspace.recentHint" : "workspace.starredHint")}</Typography>
              </Stack>
            )}
          </Stack>
          <Box component="ul" sx={{ p: 0, m: 0 }}>
            {files.map((file) => (
              <WorkspaceRow
                key={file.id}
                file={file}
                view={view}
                selected={selected.has(file.id)}
                limitReached={selected.size >= maxWorkspaceSelection}
                disabled={disabled}
                onToggle={() => toggle(file.id)}
                onOpen={(locate) => open(file.id, locate)}
                onChange={(type) => change(type, [file])}
              />
            ))}
          </Box>
        </>
      )}
      {status === "failed" && (
        <Alert severity="error" action={<Button onClick={retry}>{t("uploader.retry")}</Button>}>
          {t("workspace.loadError")}
        </Alert>
      )}
      {status === "ready" && next && (
        <Box textAlign="center" py={2}>
          <Button disabled={disabled} variant="outlined" onClick={loadMore}>
            {t("navbar.loadMore")}
          </Button>
        </Box>
      )}
      {status === "ready" && !files.length && !next && (
        <Stack role="status" alignItems="center" py={6} gap={1.5} color="text.secondary" textAlign="center">
          {query.trim() ? (
            <SearchOffRounded fontSize="large" />
          ) : recent ? (
            <HistoryRounded fontSize="large" />
          ) : (
            <StarOutlineRounded fontSize="large" />
          )}
          <Typography variant="h6" color="text.primary">
            {t(query.trim() ? "workspace.noMatches" : recent ? "workspace.emptyRecent" : "workspace.emptyStarred")}
          </Typography>
          {query.trim() ? (
            <Button onClick={() => search("")}>{t("workspace.clearFilter")}</Button>
          ) : (
            <>
              <Typography variant="body2" maxWidth={420}>
                {t(recent ? "workspace.emptyRecentHint" : "workspace.emptyStarredHint")}
              </Typography>
              <Button component={Link} to="/home" variant="outlined">
                {t("navbar.myFiles")}
              </Button>
            </>
          )}
        </Stack>
      )}
    </Box>
  );
}
