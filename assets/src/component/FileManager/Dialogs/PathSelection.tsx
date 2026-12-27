import { DialogContent, Typography, useMediaQuery, useTheme } from "@mui/material";
import { useCallback, useMemo, useState } from "react";
import { Trans, useTranslation } from "react-i18next";
import { FileResponse, FileType, NavigatorCapability } from "../../../api/explorer.ts";
import { closePathSelectionDialog } from "../../../redux/globalStateSlice.ts";
import { useAppDispatch, useAppSelector } from "../../../redux/hooks.ts";
import { pathSelectionDialogPromisePool } from "../../../redux/thunks/dialog.ts";
import Boolset from "../../../util/boolset.ts";
import SessionManager from "../../../session";
import { canRestoreHere } from "../../../util/recovery";
import { validShareDestination } from "../../../util/permission.ts";
import { FileManagerIndex } from "../FileManager.tsx";
import CrUri, { Filesystem } from "../../../util/uri.ts";
import DraggableDialog from "../../Dialogs/DraggableDialog.tsx";
import FileBadge from "../FileBadge.tsx";
import FolderPicker, { useFolderSelector } from "../FolderPicker.tsx";

export const PathSelectionVariantOptions = {
  restore: "restore",
  copy: "copy",
  move: "move",
  shortcut: "shortcut",
};

interface SelectedFolderIndicatorProps {
  selectedFile?: FileResponse;
  selectedPath?: string;
  variant: PathSelectionVariant;
}

interface PathSelectionVariant {
  indicator: string;
  title: string;
  disableSharedWithMe?: boolean;
  disableTrash?: boolean;
}

export const PathSelectionVariants: Record<string, PathSelectionVariant> = {
  restore: {
    indicator: "recovery.destination",
    title: "recovery.restoreTo",
    disableSharedWithMe: true,
    disableTrash: true,
  },
  copy: {
    indicator: "fileManager.copyToDst",
    title: "application:fileManager.copyTo",
    disableSharedWithMe: true,
    disableTrash: true,
  },
  move: {
    indicator: "fileManager.moveToDst",
    title: "application:fileManager.moveTo",
    disableSharedWithMe: true,
    disableTrash: true,
  },
  shortcut: {
    indicator: "application:modals.createShortcutTo",
    title: "application:modals.createShortcut",
    disableSharedWithMe: true,
    disableTrash: true,
  },
  saveAs: {
    indicator: "application:modals.saveToTitleDescription",
    title: "application:modals.saveAs",
    disableSharedWithMe: true,
    disableTrash: true,
  },
  saveTo: {
    indicator: "application:modals.saveToTitleDescription",
    title: "application:modals.saveToTitle",
    disableSharedWithMe: true,
    disableTrash: true,
  },
  extractTo: {
    indicator: "application:modals.decompressToDst",
    title: "application:modals.decompressTo",
    disableSharedWithMe: true,
    disableTrash: true,
  },
  downloadTo: {
    indicator: "application:modals.downloadToDst",
    title: "application:modals.downloadTo",
    disableSharedWithMe: true,
    disableTrash: true,
  },
  searchIn: {
    indicator: "application:navbar.searchInBase",
    title: "application:navbar.searchBase",
  },
  davAccountRoot: {
    indicator: "application:setting.rootFolderIn",
    title: "application:setting.rootFolder",
    disableSharedWithMe: true,
    disableTrash: true,
  },
};

export const SelectedFolderIndicator = ({ selectedFile, selectedPath, variant }: SelectedFolderIndicatorProps) => {
  const theme = useTheme();
  const isMobile = useMediaQuery(theme.breakpoints.down("sm"));
  if (!selectedFile && !selectedPath) {
    return null;
  }

  const badge = (
    <FileBadge
      file={selectedFile}
      variant={"outlined"}
      sx={{ mx: 1, maxWidth: isMobile ? "150px" : "initial" }}
      simplifiedFile={
        selectedPath
          ? {
              path: selectedPath,
              type: FileType.folder,
            }
          : undefined
      }
    />
  );
  return (
    <Typography variant={"body2"} color={"text.secondary"}>
      {isMobile ? badge : <Trans i18nKey={variant.indicator} ns={"application"} components={[badge]} />}
    </Typography>
  );
};

const PathSelection = () => {
  const { t } = useTranslation();
  const dispatch = useAppDispatch();

  const [loading, setLoading] = useState(false);

  const open = useAppSelector((state) => state.globalState.pathSelectDialogOpen);
  const variant = useAppSelector((state) => state.globalState.pathSelectDialogVariant);
  const promiseId = useAppSelector((state) => state.globalState.pathSelectPromiseId);
  const initialPath = useAppSelector((state) => state.globalState.pathSelectInitialPath);

  const variantProps = useMemo(
    () => (variant ? PathSelectionVariants[variant] : PathSelectionVariants["copy"]),
    [variant],
  );

  const [selectedFile, selectedPath] = useFolderSelector();
  const currentPath = useAppSelector((state) => state.fileManager[FileManagerIndex.main].pure_path);
  const parent = useAppSelector((state) => state.fileManager[FileManagerIndex.selector].list?.parent);
  const pending = useAppSelector((state) => state.fileManager[FileManagerIndex.selector].loading);
  const accountId = SessionManager.currentLoginOrNull()?.user.id;

  const onClose = useCallback(() => {
    dispatch(closePathSelectionDialog());
    if (promiseId) {
      pathSelectionDialogPromisePool[promiseId]?.resolve();
    }
  }, [dispatch, promiseId]);

  const disabled = useMemo(() => {
    const dst = selectedPath;
    if (dst) {
      if (variant === PathSelectionVariantOptions.restore) {
        return pending || !canRestoreHere(dst, selectedFile ?? parent, accountId);
      }
      const crUri = new CrUri(dst);
      if (
        currentPath &&
        (variant === PathSelectionVariantOptions.copy || variant === PathSelectionVariantOptions.move)
      ) {
        const src = new CrUri(currentPath);
        if (src.fs() === Filesystem.share || crUri.fs() === Filesystem.share) {
          const folder = selectedFile ?? parent;
          return (
            !validShareDestination(src, crUri, variant === PathSelectionVariantOptions.copy) ||
            src.toString() === crUri.toString() ||
            !new Boolset(folder?.capability).enabled(NavigatorCapability.create_file)
          );
        }
      }
      if (variantProps.disableSharedWithMe && crUri.fs() == Filesystem.shared_with_me) {
        return true;
      }
      if (variantProps.disableTrash && crUri.fs() == Filesystem.trash) {
        return true;
      }
    }

    return !selectedPath;
  }, [selectedPath, variantProps, currentPath, variant, parent, selectedFile, pending, accountId]);

  const onAccept = useCallback(() => {
    if (disabled || !promiseId || !selectedPath) return;
    dispatch(closePathSelectionDialog());
    pathSelectionDialogPromisePool[promiseId]?.resolve(selectedPath);
  }, [dispatch, selectedPath, promiseId, disabled]);

  return (
    <DraggableDialog
      title={t(variantProps.title)}
      showActions
      loading={loading}
      disabled={disabled}
      secondaryAction={
        <SelectedFolderIndicator variant={variantProps} selectedFile={selectedFile} selectedPath={selectedPath} />
      }
      onAccept={onAccept}
      dialogProps={{
        open: open ?? false,
        onClose: onClose,
        fullWidth: true,
        maxWidth: "lg",
        disableRestoreFocus: true,
        PaperProps: {
          sx: {
            height: "100%",
          },
        },
      }}
    >
      <DialogContent sx={{ display: "flex", pb: 0 }}>
        <FolderPicker
          disableSharedWithMe={variantProps.disableSharedWithMe}
          disableTrash={variantProps.disableTrash}
          initialPath={initialPath}
        />
      </DialogContent>
    </DraggableDialog>
  );
};
export default PathSelection;
