import { Box, Divider, Typography } from "@mui/material";
import HoverPopover from "material-ui-popup-state/HoverPopover";
import type { ComponentProps } from "react";
import { Fragment, useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { getTasksPhaseProgress } from "../../../api/api.ts";
import { TaskProgress, TaskProgresses } from "../../../api/workflow.ts";
import { useAppDispatch } from "../../../redux/hooks.ts";
import { sizeToString } from "../../../util";
import LoadingCircle from "../../Common/LoadingCircle.tsx";
import StepProgress from "./StepProgress.tsx";

export interface StepProgressPopoverProps extends ComponentProps<typeof HoverPopover> {
  taskId: string;
}

export const ProgressKeys = {
  relocate: "relocate",
  upload: "upload",
  upload_single_: "upload_single_",
  archive_count: "archive_count",
  archive_size: "archive_size",
  upload_count: "upload_count",
  extract_count: "extract_count",
  extract_size: "extract_size",
  download: "download",
  imported: "imported",
  indexed: "indexed",
  rebuild_index: "rebuild_index",
};

const Progress = ({ pkey, p }: { pkey: string; p: TaskProgress }) => {
  const { t } = useTranslation();
  if (pkey == ProgressKeys.relocate) {
    return (
      <StepProgress
        title={t("setting.relocatedEntities")}
        secondary={`${p.current} / ${p.total}`}
        progress={(100 * p.current) / Math.max(p.total, 1)}
      />
    );
  }

  if (pkey == ProgressKeys.imported) {
    return (
      <StepProgress
        title={t("setting.importedFiles")}
        secondary={`${p.current} / ${p.total}`}
        progress={(100 * p.current) / Math.max(p.total, 1)}
      />
    );
  }

  if (pkey == ProgressKeys.indexed) {
    return (
      <StepProgress
        indeterminate={p.total == 0}
        title={t("setting.indexedFiles")}
        secondary={`${p.current}`}
        progress={(100 * p.current) / Math.max(p.total, 1)}
      />
    );
  }

  if (pkey.startsWith(ProgressKeys.upload_single_)) {
    return (
      <StepProgress
        title={t("setting.uploadWorker", {
          num: pkey.replace(ProgressKeys.upload_single_, ""),
        })}
        secondary={`${sizeToString(p.current)} / ${sizeToString(p.total)}`}
        progress={(100 * p.current) / Math.max(p.total, 1)}
      />
    );
  }

  if (pkey == ProgressKeys.archive_count) {
    let secondary = `${p.current}`;
    if (p.total != 0) {
      secondary += ` / ${p.total}`;
    }
    return (
      <StepProgress
        indeterminate={p.total == 0}
        title={t("setting.archivedFiles")}
        secondary={secondary}
        progress={(100 * p.current) / Math.max(p.total, 1)}
      />
    );
  }

  if (pkey == ProgressKeys.archive_size) {
    let secondary = sizeToString(p.current);
    if (p.total != 0) {
      secondary += ` / ${sizeToString(p.total)}`;
    }
    return (
      <StepProgress
        indeterminate={p.total == 0}
        title={t("setting.archivedFilesSize")}
        secondary={secondary}
        progress={(100 * p.current) / Math.max(p.total, 1)}
      />
    );
  }

  if (pkey == ProgressKeys.upload) {
    return (
      <StepProgress
        title={t("setting.uploadedSize")}
        secondary={`${sizeToString(p.current)} / ${sizeToString(p.total)}`}
        progress={(100 * p.current) / Math.max(p.total, 1)}
      />
    );
  }

  if (pkey == ProgressKeys.extract_size) {
    let secondary = sizeToString(p.current);
    if (p.total != 0) {
      secondary += ` / ${sizeToString(p.total)}`;
    }
    return (
      <StepProgress
        indeterminate={p.total == 0}
        title={t("setting.extractedFilesSize")}
        secondary={secondary}
        progress={(100 * p.current) / Math.max(p.total, 1)}
      />
    );
  }

  if (pkey == ProgressKeys.extract_count) {
    let secondary = `${p.current}`;
    if (p.total != 0) {
      secondary += ` / ${p.total}`;
    }
    return (
      <StepProgress
        indeterminate={p.total == 0}
        title={t("setting.extractedFiles")}
        secondary={secondary}
        progress={(100 * p.current) / Math.max(p.total, 1)}
      />
    );
  }

  if (pkey == ProgressKeys.upload_count) {
    let secondary = `${p.current}`;
    if (p.total != 0) {
      secondary += ` / ${p.total}`;
    }
    return (
      <StepProgress
        indeterminate={p.total == 0}
        title={t("setting.transferredFiles")}
        secondary={secondary}
        progress={(100 * p.current) / Math.max(p.total, 1)}
      />
    );
  }

  if (pkey == ProgressKeys.rebuild_index) {
    return (
      <StepProgress
        title={t("setting.ftsIndexedFiles")}
        secondary={`${p.current} / ${p.total}`}
        progress={(100 * p.current) / Math.max(p.total, 1)}
      />
    );
  }

  if (pkey == ProgressKeys.download) {
    return (
      <StepProgress
        title={t("setting.downloaded")}
        secondary={`${sizeToString(p.current)} / ${sizeToString(p.total)}`}
        progress={(100 * p.current) / Math.max(p.total, 1)}
      />
    );
  }
};

const StepProgressPopover = ({ taskId, open, ...rest }: StepProgressPopoverProps) => {
  const { t } = useTranslation();
  const dispatch = useAppDispatch();
  const stopPropagation = useCallback((e: any) => e.stopPropagation(), []);
  const [result, setResult] = useState<{ taskId: string; progress: TaskProgresses }>();
  const progress = result?.taskId === taskId ? result.progress : undefined;

  useEffect(() => {
    if (!open) return;
    let active = true;
    setResult(undefined);
    dispatch(getTasksPhaseProgress(taskId))
      .then((progress) => {
        if (active) setResult({ taskId, progress });
      })
      .catch(() => {
        if (active) setResult({ taskId, progress: {} });
      });
    return () => {
      active = false;
    };
  }, [dispatch, open, taskId]);

  return (
    <HoverPopover
      open={open}
      onMouseDown={stopPropagation}
      onMouseUp={stopPropagation}
      onClick={stopPropagation}
      {...rest}
      anchorOrigin={{
        vertical: "bottom",
        horizontal: "center",
      }}
      transformOrigin={{
        vertical: "top",
        horizontal: "center",
      }}
    >
      <Box className="delighted-enter" sx={{ p: 1, minWidth: 200 }}>
        {!progress && <LoadingCircle aria-label={t("setting.taskProgress")} sx={{ my: 1 }} />}
        {progress &&
          Object.keys(progress).map((key, index) => (
            <Fragment key={key}>
              <Progress pkey={key} p={progress[key]} />
              {index < Object.keys(progress).length - 1 && <Divider sx={{ pt: 1, mb: 0.5 }} />}
            </Fragment>
          ))}
        {progress && Object.keys(progress).length == 0 && (
          <Typography variant={"caption"} color={"text.secondary"}>
            {t("setting.progressNotAvailable")}
          </Typography>
        )}
      </Box>
    </HoverPopover>
  );
};

export default StepProgressPopover;
