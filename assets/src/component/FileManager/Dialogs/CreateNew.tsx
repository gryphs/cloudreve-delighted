import { useTranslation } from "react-i18next";
import { DialogContent, Stack } from "@mui/material";
import { useAppDispatch, useAppSelector } from "../../../redux/hooks.ts";
import { useRef, useState } from "react";
import DraggableDialog from "../../Dialogs/DraggableDialog.tsx";
import { createNewDialogPromisePool } from "../../../redux/thunks/dialog.ts";
import { FilledTextField } from "../../Common/StyledComponents.tsx";
import { closeCreateNewDialog, CreateNewDialogType } from "../../../redux/globalStateSlice.ts";
import { submitCreateNew } from "../../../redux/thunks/file.ts";
import { FileType } from "../../../api/explorer.ts";

const CreateNew = () => {
  const { t } = useTranslation();
  const dispatch = useAppDispatch();

  const [loading, setLoading] = useState(false);
  const formRef = useRef<HTMLFormElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  const open = useAppSelector((state) => state.globalState.createNewDialogOpen);
  const promiseId = useAppSelector((state) => state.globalState.createNewPromiseId);
  const type = useAppSelector((state) => state.globalState.createNewDialogType);
  const defaultName = useAppSelector((state) => state.globalState.createNewDialogDefault);
  const fmIndex = useAppSelector((state) => state.globalState.createNewDialogFmIndex) ?? 0;

  const onClose = () => {
    dispatch(closeCreateNewDialog());
    if (promiseId) createNewDialogPromisePool[promiseId]?.reject("cancel");
  };

  const onAccept = async (event?: React.FormEvent<HTMLFormElement>) => {
    event?.preventDefault();
    if (loading || !inputRef.current || !formRef.current?.reportValidity()) return;

    setLoading(true);
    try {
      const fileType = type === CreateNewDialogType.folder ? FileType.folder : FileType.file;
      const file = await dispatch(submitCreateNew(fmIndex, inputRef.current.value, fileType));
      if (promiseId) createNewDialogPromisePool[promiseId]?.resolve(file);
      dispatch(closeCreateNewDialog());
    } catch {
      // The request handler displays the error. Keep the entered name for the next attempt.
      inputRef.current?.focus();
    } finally {
      setLoading(false);
    }
  };

  return (
    <DraggableDialog
      title={t(
        type == CreateNewDialogType.folder ? "application:fileManager.newFolder" : "application:fileManager.newFile",
      )}
      showActions
      loading={loading}
      showCancel
      onAccept={() => onAccept()}
      dialogProps={{
        open: open ?? false,
        onClose: onClose,
        fullWidth: true,
        maxWidth: "sm",
        disableRestoreFocus: true,
      }}
    >
      <DialogContent>
        <Stack spacing={2}>
          <form ref={formRef} onSubmit={onAccept}>
            <FilledTextField
              key={promiseId}
              inputRef={inputRef}
              variant="filled"
              autoFocus
              margin="dense"
              label={t(
                type == CreateNewDialogType.folder ? "application:modals.folderName" : "application:modals.fileName",
              )}
              type="text"
              defaultValue={defaultName}
              onFocus={({ target }) => {
                if (target.value !== defaultName) return;
                const dot = type === CreateNewDialogType.folder ? -1 : target.value.lastIndexOf(".");
                target.setSelectionRange(0, dot > 0 ? dot : target.value.length);
              }}
              fullWidth
              required
            />
          </form>
        </Stack>
      </DialogContent>
    </DraggableDialog>
  );
};
export default CreateNew;
