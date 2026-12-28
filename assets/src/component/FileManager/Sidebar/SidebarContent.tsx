import { Alert, Box, Tab, Tabs } from "@mui/material";
import { lazy, Suspense, useId, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { FileResponse } from "../../../api/explorer.ts";
import type { SidebarTab } from "../../../redux/globalStateSlice";
import SessionManager from "../../../session";
import LoadingCircle from "../../Common/LoadingCircle";
import useActionDisplayOpt from "../ContextMenu/useActionDisplayOpt.ts";
import Details from "./Details.tsx";
import { discussionTarget } from "./Discussion/model.ts";
import Header from "./Header.tsx";

const Discussion = lazy(() => import("./Discussion/Discussion"));

export interface SidebarContentProps {
  target: FileResponse | undefined | null;
  initialTab?: SidebarTab;
  unavailable?: boolean;
  inPhotoViewer?: boolean;
  setTarget: (target: FileResponse | undefined | null) => void;
}

function Panels({
  target,
  initialTab = "details",
  inPhotoViewer,
  setTarget,
  accountId,
}: SidebarContentProps & { target: FileResponse; accountId?: string }) {
  const { t } = useTranslation();
  const id = useId();
  const options = useActionDisplayOpt([target]);
  const discussion = useMemo(() => discussionTarget(target, accountId), [target, accountId]);
  const [tab, setTab] = useState<SidebarTab>(initialTab);
  const [visited, setVisited] = useState(initialTab === "discussion");
  const showingDiscussion = discussion && tab === "discussion";

  return (
    <>
      {discussion && (
        <Tabs
          variant="fullWidth"
          value={tab}
          aria-label={t("fileManager.details")}
          onChange={(_, value) => {
            setTab(value);
            if (value === "discussion") setVisited(true);
          }}
          sx={{ flexShrink: 0, "& .MuiTab-root": { minWidth: 0, textTransform: "none" } }}
        >
          <Tab value="details" id={`${id}-info`} aria-controls={`${id}-file`} label={t("fileManager.details")} />
          <Tab value="discussion" id={`${id}-comments`} aria-controls={`${id}-threads`} label={t("discussion.title")} />
        </Tabs>
      )}
      <Box sx={{ borderBottom: 1, borderColor: "divider" }} />
      <Box
        className="delighted-enter"
        role={discussion ? "tabpanel" : undefined}
        id={`${id}-file`}
        aria-labelledby={discussion ? `${id}-info` : undefined}
        hidden={!!showingDiscussion}
        sx={{ px: 2, py: 1, overflow: "auto" }}
      >
        <Details inPhotoViewer={inPhotoViewer} target={target} setTarget={setTarget} targetDisplayOptions={options} />
      </Box>
      {discussion && (
        <Box
          className="delighted-enter"
          role="tabpanel"
          id={`${id}-threads`}
          aria-labelledby={`${id}-comments`}
          hidden={!showingDiscussion}
          sx={{ px: 1.5, py: 1.5, overflow: "auto" }}
        >
          {visited && (
            <Suspense fallback={<LoadingCircle aria-label={t("discussion.title")} sx={{ my: 2 }} />}>
              <Discussion target={discussion} />
            </Suspense>
          )}
        </Box>
      )}
    </>
  );
}

const SidebarContent = ({ target, initialTab, inPhotoViewer, setTarget, unavailable }: SidebarContentProps) => {
  const { t } = useTranslation();
  const accountId = SessionManager.currentLoginOrNull()?.user.id;
  return (
    <Box className="delighted-interactions" sx={{ display: "flex", flexDirection: "column", height: "100%" }}>
      <Header target={target} />
      {unavailable && <Alert severity="warning">{t("workspace.unavailable")}</Alert>}
      {target != null && (
        <Panels
          key={JSON.stringify([accountId, target.id, target.path, initialTab])}
          initialTab={initialTab}
          accountId={accountId}
          target={target}
          inPhotoViewer={inPhotoViewer}
          setTarget={setTarget}
        />
      )}
    </Box>
  );
};

export default SidebarContent;
