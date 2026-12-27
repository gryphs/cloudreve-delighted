import FolderOpenOutlined from "@mui/icons-material/FolderOpenOutlined";
import HistoryRounded from "@mui/icons-material/HistoryRounded";
import { Alert, Box, Button, ButtonBase, IconButton, Tab, Tabs, Tooltip, Typography } from "@mui/material";
import { useId, useState } from "react";
import { useTranslation } from "react-i18next";
import type { FileResponse } from "../../../api/explorer";
import type { StorageView } from "../../../api/workspace";
import { sizeToString } from "../../../util";
import CrUri from "../../../util/uri";
import FileIcon from "../../FileManager/Explorer/FileIcon";
import { useOwnedPage } from "../Workspace/useOwnedPage";
import WorkspacePanel from "../Workspace/WorkspacePanel";

export default function StorageFiles({ accountId }: { accountId: string }) {
  const { t } = useTranslation();
  const [view, setView] = useState<StorageView>("largest");
  const [query, setQuery] = useState("");

  return (
    <Box sx={{ containerType: "inline-size" }}>
      <Tabs
        value={view}
        onChange={(_, value: StorageView) => setView(value)}
        aria-label={t("navbar.storage")}
        sx={{
          borderBottom: 1,
          borderColor: "divider",
          "& .MuiTab-root": { minWidth: 0, textTransform: "none", overflowWrap: "anywhere", maxWidth: "50%" },
        }}
      >
        {(["largest", "versions"] as const).map((value) => (
          <Tab
            key={value}
            id={`workspace-${value}`}
            aria-controls="workspace-panel"
            value={value}
            label={t(`storageUsage.${value}`)}
          />
        ))}
      </Tabs>
      {/* Keep the name filter, never the cursor or a pending navigation, when changing order. */}
      <StorageList key={view} accountId={accountId} view={view} query={query} setQuery={setQuery} />
    </Box>
  );
}

interface StorageListProps {
  accountId: string;
  view: StorageView;
  query: string;
  setQuery: (value: string) => void;
}

function StorageList({ accountId, view, query, setQuery }: StorageListProps) {
  const { t } = useTranslation();
  const { files, paging, busy, unavailable, navigate } = useOwnedPage(view, accountId, query);
  const search = (value: string) => {
    setQuery(value);
    paging.search(value);
  };

  return (
    <WorkspacePanel view={view} paging={{ ...paging, search }} busy={busy} hasRows={!!files.length}>
      {unavailable && (
        <Alert severity="warning" action={<Button onClick={paging.refresh}>{t("fileManager.refresh")}</Button>}>
          {t("workspace.unavailable")}
        </Alert>
      )}
      {!!files.length && (
        <>
          <Typography variant="body2" color="text.secondary" sx={{ mb: 1 }}>
            {t(`storageUsage.${view}Hint`)}
          </Typography>
          <Box component="ul" sx={{ p: 0, m: 0, listStyle: "none" }} aria-label={t(`storageUsage.${view}`)}>
            {files.map((file) => (
              <StorageRow
                key={file.id}
                file={file}
                view={view}
                disabled={busy || paging.status === "loading"}
                open={(action) => navigate(file.id, action)}
              />
            ))}
          </Box>
        </>
      )}
    </WorkspacePanel>
  );
}

interface StorageRowProps {
  file: FileResponse;
  view: StorageView;
  disabled: boolean;
  open: (action: "details" | "locate" | "versions") => void;
}

function StorageRow({ file, view, disabled, open }: StorageRowProps) {
  const { t } = useTranslation();
  const rowId = useId();
  const path = [t("navbar.myFiles"), ...new CrUri(file.path).parent().elements()].join(" / ");
  const details = t("storageUsage.details");
  const locate = t("fileManager.openParentFolder");
  const manage = t("fileManager.manageVersions");

  return (
    <Box
      component="li"
      sx={{
        display: "grid",
        gridTemplateAreas: '"name current history versions" "path current history versions"',
        gridTemplateColumns: "minmax(0, 1fr) minmax(100px, 18%) minmax(110px, 20%) auto",
        alignItems: "center",
        columnGap: 1,
        py: 0.75,
        borderBottom: 1,
        borderColor: "divider",
        "&:hover": { bgcolor: "action.hover" },
        "& .MuiButtonBase-root.Mui-focusVisible": {
          outline: "2px solid",
          outlineColor: "primary.main",
          outlineOffset: -2,
        },
        "@container (max-width: 580px)": {
          gridTemplateColumns: "minmax(0, 1fr) minmax(0, 1fr) auto",
          gridTemplateAreas: '"name name versions" "path path versions" "current history history"',
          columnGap: 0.75,
          py: 1,
        },
      }}
    >
      <ButtonBase
        disabled={disabled}
        onClick={() => open("details")}
        aria-label={`${details} ${file.name}`}
        aria-describedby={`${rowId}-path ${rowId}-current ${rowId}-history`}
        sx={{ gridArea: "name", minWidth: 0, borderRadius: 1, gap: 1, justifyContent: "flex-start", minHeight: 34 }}
      >
        <FileIcon file={file} variant="small" sx={{ display: "flex", p: 0 }} />
        <Typography noWrap variant="body2" fontWeight={600} title={file.name}>
          {file.name}
        </Typography>
      </ButtonBase>
      <Tooltip title={disabled ? "" : `${locate} · ${path}`}>
        <ButtonBase
          disabled={disabled}
          onClick={() => open("locate")}
          aria-label={`${locate} ${file.name}`}
          aria-describedby={`${rowId}-path`}
          sx={{
            gridArea: "path",
            minWidth: 0,
            borderRadius: 1,
            color: "text.secondary",
            gap: 0.75,
            justifyContent: "flex-start",
            minHeight: 32,
          }}
        >
          <FolderOpenOutlined fontSize="small" />
          <Typography noWrap variant="caption" id={`${rowId}-path`}>
            {path}
          </Typography>
        </ButtonBase>
      </Tooltip>
      {(["current", "history"] as const).map((part) => {
        const current = part === "current";
        const primary = current === (view === "largest");
        const bytes = current ? file.size : file.history_bytes!;
        return (
          <Box
            key={part}
            id={`${rowId}-${part}`}
            sx={{
              gridArea: part,
              minWidth: 0,
              overflowWrap: "anywhere",
              "@container (max-width: 580px)": { alignSelf: "start" },
            }}
          >
            <Typography variant="caption" color="text.secondary">
              {current ? t("storageUsage.current") : `${t("storageUsage.versions")} (${file.history_count})`}
            </Typography>
            <Typography
              title={`${bytes.toLocaleString()} B`}
              variant="body2"
              color={primary ? "primary.main" : "text.primary"}
              sx={{ fontWeight: primary ? 600 : 400, fontVariantNumeric: "tabular-nums" }}
            >
              {sizeToString(bytes)}
            </Typography>
          </Box>
        );
      })}
      <Box sx={{ gridArea: "versions" }}>
        <Tooltip title={disabled ? "" : manage}>
          <IconButton
            disabled={disabled}
            aria-label={`${manage} ${file.name}`}
            aria-describedby={`${rowId}-path ${rowId}-history`}
            onClick={() => open("versions")}
            sx={{ minWidth: 44, minHeight: 44 }}
          >
            <HistoryRounded />
          </IconButton>
        </Tooltip>
      </Box>
    </Box>
  );
}
