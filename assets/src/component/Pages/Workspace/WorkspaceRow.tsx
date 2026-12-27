import FolderOpenOutlined from "@mui/icons-material/FolderOpenOutlined";
import HistoryToggleOffRounded from "@mui/icons-material/HistoryToggleOffRounded";
import StarOutlineRounded from "@mui/icons-material/StarOutlineRounded";
import StarRounded from "@mui/icons-material/StarRounded";
import { Box, ButtonBase, Checkbox, IconButton, Stack, Tooltip, Typography } from "@mui/material";
import { useId } from "react";
import { useTranslation } from "react-i18next";
import type { FileResponse } from "../../../api/explorer.ts";
import type { WorkspaceView } from "../../../api/workspace.ts";
import CrUri from "../../../util/uri.ts";
import TimeBadge from "../../Common/TimeBadge.tsx";
import FileIcon from "../../FileManager/Explorer/FileIcon.tsx";

interface WorkspaceRowProps {
  file: FileResponse;
  view: WorkspaceView;
  selected: boolean;
  limitReached: boolean;
  disabled: boolean;
  onToggle: () => void;
  onOpen: (locate: boolean) => void;
  onChange: (type: "star" | "remove") => void;
}

export default function WorkspaceRow({
  file,
  view,
  selected,
  limitReached,
  disabled,
  onToggle,
  onOpen,
  onChange,
}: WorkspaceRowProps) {
  const { t } = useTranslation();
  const rowId = useId();
  const parent = new CrUri(file.path).parent();
  const path = [t("navbar.myFiles"), ...parent.elements()].join(" / ");
  const recent = view === "recent";
  const reviews = view === "reviews";
  const timestamp = reviews ? file.last_thread_at : recent ? file.opened_at : file.starred_at;
  const open = t(reviews ? "workspace.openDiscussion" : "fileManager.open");
  const star = t(file.starred ? "workspace.removeStar" : "workspace.addStar");
  const remove = t("workspace.removeRecent");
  const locate = t("fileManager.openParentFolder");

  return (
    <Box
      component="li"
      sx={{
        display: "grid",
        gridTemplateColumns: "38px minmax(0, 1.3fr) minmax(0, 1fr) minmax(120px, 0.6fr) auto",
        gridTemplateAreas: '"select name path time actions"',
        alignItems: "center",
        columnGap: 1,
        py: 0.75,
        borderBottom: 1,
        borderColor: "divider",
        bgcolor: selected ? "action.selected" : undefined,
        "&:hover": { bgcolor: selected ? "action.selected" : "action.hover" },
        "& .MuiButtonBase-root.Mui-focusVisible": {
          outline: "2px solid",
          outlineColor: "primary.main",
          outlineOffset: -2,
        },
        "@container (max-width: 700px)": {
          gridTemplateColumns: "38px minmax(0, 1fr) auto",
          gridTemplateAreas: '"select name actions" "select path actions" "select time actions"',
          columnGap: 0.5,
          py: 1,
        },
      }}
    >
      <Checkbox
        size="small"
        sx={{ gridArea: "select" }}
        inputProps={{ "aria-label": `${t("common:select")} ${file.name}`, "aria-describedby": `${rowId}-path` }}
        checked={selected}
        disabled={disabled || (limitReached && !selected)}
        onChange={onToggle}
      />
      <ButtonBase
        sx={{ gridArea: "name", minWidth: 0, borderRadius: 1, gap: 1, justifyContent: "flex-start", minHeight: 34 }}
        aria-label={`${open} ${file.name}`}
        aria-describedby={`${rowId}-path ${rowId}-time`}
        disabled={disabled}
        onClick={() => onOpen(false)}
      >
        <FileIcon file={file} sx={{ p: 0, display: "flex", "@container (max-width: 380px)": { display: "none" } }} />
        <Typography noWrap title={file.name} variant="body2" fontWeight={500}>
          {file.name}
        </Typography>
      </ButtonBase>
      <Tooltip title={disabled ? "" : `${locate} · ${path}`}>
        <ButtonBase
          sx={{
            gridArea: "path",
            minWidth: 0,
            borderRadius: 1,
            gap: 0.75,
            justifyContent: "flex-start",
            minHeight: 32,
            color: "text.secondary",
            "&:hover": { color: "primary.main" },
          }}
          aria-label={`${locate} ${file.name} · ${path}`}
          disabled={disabled}
          onClick={() => onOpen(true)}
        >
          <FolderOpenOutlined sx={{ fontSize: 18 }} />
          <Typography noWrap variant="body2" id={`${rowId}-path`}>
            {path}
          </Typography>
        </ButtonBase>
      </Tooltip>
      <Box
        id={`${rowId}-time`}
        sx={{ gridArea: "time", color: "text.secondary", typography: "caption", overflowWrap: "anywhere" }}
      >
        {reviews ? (
          <Box component="span" sx={{ display: "block", color: "primary.main", fontWeight: 600 }}>
            {t("workspace.openThreads", { num: file.open_threads })}
          </Box>
        ) : (
          <Box component="span" sx={{ display: "block", "@container (max-width: 700px)": { display: "inline" } }}>
            {t(recent ? "workspace.lastOpened" : "workspace.starredAt")}
            <Box component="span" sx={{ display: "none", "@container (max-width: 700px)": { display: "inline" } }}>
              {" · "}
            </Box>
          </Box>
        )}
        {reviews && `${t("workspace.lastActivity")} · `}
        {timestamp ? <TimeBadge datetime={timestamp} variant="inherit" /> : "—"}
      </Box>
      <Stack direction="row" sx={{ gridArea: "actions" }}>
        <Tooltip title={disabled ? "" : star}>
          <IconButton
            aria-label={`${star} ${file.name}`}
            aria-pressed={!!file.starred}
            disabled={disabled}
            onClick={() => onChange("star")}
          >
            {file.starred ? <StarRounded color="warning" /> : <StarOutlineRounded />}
          </IconButton>
        </Tooltip>
        {recent && (
          <Tooltip title={disabled ? "" : remove}>
            <IconButton aria-label={`${remove} ${file.name}`} disabled={disabled} onClick={() => onChange("remove")}>
              <HistoryToggleOffRounded />
            </IconButton>
          </Tooltip>
        )}
      </Stack>
    </Box>
  );
}
