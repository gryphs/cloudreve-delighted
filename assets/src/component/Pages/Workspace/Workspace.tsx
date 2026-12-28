import ForumOutlined from "@mui/icons-material/ForumOutlined";
import HistoryRounded from "@mui/icons-material/HistoryRounded";
import HistoryToggleOffRounded from "@mui/icons-material/HistoryToggleOffRounded";
import LockOutlined from "@mui/icons-material/LockOutlined";
import PeopleOutlineRounded from "@mui/icons-material/PeopleOutlineRounded";
import StarOutlineRounded from "@mui/icons-material/StarOutlineRounded";
import StarRounded from "@mui/icons-material/StarRounded";
import { Alert, Box, Button, Checkbox, Container, Stack, Tab, Tabs, Tooltip, Typography } from "@mui/material";
import { useEffect } from "react";
import { useTranslation } from "react-i18next";
import { Navigate, useSearchParams } from "react-router-dom";
import type { WorkspaceView } from "../../../api/workspace.ts";
import { useAppDispatch } from "../../../redux/hooks.ts";
import { loadSiteConfig } from "../../../redux/thunks/site.ts";
import PageTitle from "../../../router/PageTitle.tsx";
import SessionManager from "../../../session";
import { maxWorkspaceSelection, toggleStarValue } from "../../../util/workspace.ts";
import PageContainer from "../PageContainer.tsx";
import ReceivedShares from "./ReceivedShares";
import WorkspacePanel, { WorkspaceTab } from "./WorkspacePanel";
import { useWorkspace } from "./useWorkspace.ts";
import WorkspaceRow from "./WorkspaceRow.tsx";

const views = [
  { value: "recent", icon: <HistoryRounded fontSize="small" /> },
  { value: "starred", icon: <StarOutlineRounded fontSize="small" /> },
  { value: "shared", icon: <PeopleOutlineRounded fontSize="small" /> },
  { value: "reviews", icon: <ForumOutlined fontSize="small" /> },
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
      <Container
        className="delighted-interactions"
        maxWidth="lg"
        sx={{ containerType: "inline-size", my: { xs: -2, sm: -1 } }}
      >
        <Typography variant="h4" component="h1" sx={{ fontWeight: 600, fontSize: { xs: 24, sm: 30 }, mb: 1 }}>
          {t("workspace.title")}
        </Typography>
        <Tabs
          value={view}
          onChange={(_, value: WorkspaceTab) => setParams(value === "recent" ? {} : { view: value })}
          aria-label={t("workspace.title")}
          variant="scrollable"
          scrollButtons="auto"
          allowScrollButtonsMobile
          sx={{
            borderBottom: 1,
            borderColor: "divider",
            "& .MuiTab-root": { minHeight: 48, px: 2, textTransform: "none" },
            "@container (max-width: 540px)": {
              "& .MuiTab-root": { minWidth: 0, px: 0.875 },
              "& .MuiTab-icon": { display: "none" },
            },
          }}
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
        {view === "shared" ? (
          <ReceivedShares key={accountId} accountId={accountId} />
        ) : (
          <WorkspaceFiles key={`${accountId}/${view}`} accountId={accountId} view={view} />
        )}
      </Container>
    </PageContainer>
  );
}

function WorkspaceFiles({ accountId, view }: { accountId: string; view: WorkspaceView }) {
  const { t } = useTranslation();
  const { files, selected, chosen, allSelected, toggle, toggleAll, paging, busy, unavailable, open, change } =
    useWorkspace(view, accountId);
  const disabled = paging.status === "loading" || busy;
  const recent = view === "recent";
  const addStar = toggleStarValue(chosen);
  const selectLabel =
    files.length > maxWorkspaceSelection
      ? t("workspace.maxSelection", { max: maxWorkspaceSelection })
      : t("workspace.selectLoaded");

  const showClear = recent && !paging.query.trim() && !chosen.length && (files.length > 0 || !!paging.next);
  return (
    <WorkspacePanel
      view={view}
      paging={paging}
      busy={busy}
      hasRows={!!files.length}
      actions={
        showClear && (
          <Button
            startIcon={<HistoryToggleOffRounded />}
            onClick={() => change("clear")}
            disabled={disabled}
            color="inherit"
            sx={{ ml: "auto", color: "text.secondary" }}
          >
            {t("workspace.clearRecent")}
          </Button>
        )
      }
    >
      {unavailable && (
        <Alert severity="warning" action={<Button onClick={paging.refresh}>{t("fileManager.refresh")}</Button>}>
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
                {view === "reviews" ? <ForumOutlined sx={{ fontSize: 16 }} /> : <LockOutlined sx={{ fontSize: 16 }} />}
                <Typography variant="body2">{t(`workspace.${view}Hint`)}</Typography>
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
    </WorkspacePanel>
  );
}
