import { Box, DialogContent, Divider } from "@mui/material";
import { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { closeSaveAsDialog } from "../../../redux/globalStateSlice.ts";
import { useAppDispatch, useAppSelector } from "../../../redux/hooks.ts";
import { saveAsDialogPromisePool } from "../../../redux/thunks/dialog.ts";
import { validateFileNamePure } from "../../../redux/thunks/file";
import CrUri, { Filesystem } from "../../../util/uri";
import { FileManagerIndex } from "../FileManager";
import { FilledTextField } from "../../Common/StyledComponents.tsx";
import DraggableDialog from "../../Dialogs/DraggableDialog.tsx";
import FolderPicker, { useFolderSelector } from "../FolderPicker.tsx";

const SaveAs = () => {
  const { t } = useTranslation();
  const dispatch = useAppDispatch();

  const [, selectedPath] = useFolderSelector();
  const pending = useAppSelector((state) => {
    const fm = state.fileManager[FileManagerIndex.selector];
    return fm.loading || fm.showError || !fm.list;
  });
  const open = useAppSelector((state) => state.globalState.saveAsDialogOpen);
  const source = useAppSelector((state) => {
    const fm = state.fileManager[FileManagerIndex.main];
    return fm.current_fs === Filesystem.my || fm.current_fs === Filesystem.share ? fm.pure_path : "cloudreve://my";
  });
  const initialName = useAppSelector((state) => state.globalState.saveAsInitialName);
  const conflict = useAppSelector((state) => state.globalState.saveAsConflictPath);
  const promiseId = useAppSelector((state) => state.globalState.saveAsPromiseId);
  const [name, setName] = useState("");
  const initialPath = conflict ? new CrUri(conflict).parent().toString() : source;
  const destination = open && selectedPath ? new CrUri(selectedPath) : undefined;
  const conflictName = conflict && (pending || selectedPath === initialPath) ? initialName : undefined;
  const error = open ? validateFileNamePure(name, conflictName ? [conflictName] : []) : undefined;
  const disabled = pending || !!error || !destination || ![Filesystem.my, Filesystem.share].includes(destination.fs());

  useEffect(() => {
    if (open) {
      setName(initialName ?? "");
    }
  }, [open, initialName, promiseId]);

  const onClose = useCallback(() => {
    dispatch(closeSaveAsDialog());
    if (promiseId) {
      saveAsDialogPromisePool[promiseId]?.reject("cancel");
    }
  }, [dispatch, promiseId]);

  const onAccept = useCallback(
    (e?: React.FormEvent<HTMLFormElement>) => {
      if (e) {
        e.preventDefault();
      }

      if (!disabled && promiseId && selectedPath) {
        dispatch(closeSaveAsDialog());
        saveAsDialogPromisePool[promiseId]?.resolve({
          uri: selectedPath,
          name: name,
        });
      }
    },
    [dispatch, disabled, promiseId, name, selectedPath],
  );

  return (
    <DraggableDialog
      title={t("application:modals.saveAs")}
      showActions
      disabled={disabled}
      okText={t("modals.saveAs")}
      secondaryFullWidth
      onAccept={onAccept}
      secondaryAction={
        <Box sx={{ display: "flex", alignItems: "flex-end" }}>
          <FilledTextField
            variant="filled"
            autoFocus
            margin="dense"
            onChange={(e) => setName(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.nativeEvent.isComposing && e.keyCode !== 229) {
                e.preventDefault();
                onAccept();
              }
            }}
            error={!!error}
            helperText={error}
            label={t("modals.fileName")}
            type="text"
            value={name}
            fullWidth
            required
          />
        </Box>
      }
      denseAction
      dialogProps={{
        className: "delighted-interactions",
        open: open ?? false,
        onClose: onClose,
        fullWidth: true,
        maxWidth: "lg",
        sx: {
          "& .MuiDialogActions-root": { flexWrap: "wrap", gap: 1 },
          "& .MuiDialogActions-root > :first-of-type": { minWidth: 0, flexBasis: 185 },
          "& .MuiDialogActions-root > :not(:first-of-type)": { ml: "auto" },
        },
        PaperProps: {
          sx: {
            height: "100%",
          },
        },
      }}
    >
      <DialogContent sx={{ display: "flex" }}>
        {open && <FolderPicker key={promiseId} initialPath={initialPath} disableSharedWithMe disableTrash />}
      </DialogContent>
      <Divider />
    </DraggableDialog>
  );
};
export default SaveAs;
