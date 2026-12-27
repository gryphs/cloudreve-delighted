import { useTranslation } from "react-i18next";
import { Button, DialogContent } from "@mui/material";
import { useAppDispatch, useAppSelector } from "../../../redux/hooks.ts";
import { useCallback } from "react";
import DraggableDialog, { StyledDialogContentText } from "../../Dialogs/DraggableDialog.tsx";
import { askSaveAs, staleVersionDialogPromisePool } from "../../../redux/thunks/dialog.ts";
import { closeStaleVersionDialog } from "../../../redux/globalStateSlice.ts";
import CrUri from "../../../util/uri.ts";

const StaleVersionConfirm = () => {
  const { t } = useTranslation();
  const dispatch = useAppDispatch();

  const open = useAppSelector((state) => state.globalState.staleVersionDialogOpen);
  const uri = useAppSelector((state) => state.globalState.staleVersionUri);
  const identityConflict = useAppSelector((state) => state.globalState.staleFileIdentity);
  const promiseId = useAppSelector((state) => state.globalState.staleVersionPromiseId);

  const onClose = useCallback(() => {
    dispatch(closeStaleVersionDialog());
    if (promiseId) {
      staleVersionDialogPromisePool[promiseId]?.reject("cancel");
    }
  }, [dispatch, promiseId]);

  const onAccept = useCallback(
    (e?: React.FormEvent<HTMLFormElement>) => {
      if (e) {
        e.preventDefault();
      }
      if (promiseId && !identityConflict) {
        staleVersionDialogPromisePool[promiseId]?.resolve({ overwrite: true });
        dispatch(closeStaleVersionDialog());
      }
    },
    [dispatch, promiseId, identityConflict],
  );

  const onSaveAs = useCallback(async () => {
    if (!uri) {
      return;
    }
    try {
      const fileName = new CrUri(uri).elements().pop();
      if (fileName && promiseId) {
        const saveAsDst = await dispatch(askSaveAs(fileName));
        const dst = new CrUri(saveAsDst.uri).join(saveAsDst.name);
        staleVersionDialogPromisePool[promiseId]?.resolve({
          overwrite: false,
          saveAs: dst.toString(),
        });
        dispatch(closeStaleVersionDialog());
      }
    } catch (e) {
      return;
    }
  }, [dispatch, promiseId, uri]);

  return (
    <DraggableDialog
      title={t(identityConflict ? "fileIdentity.changed" : "modals.versionConflict")}
      showActions
      hideOk={identityConflict}
      okText={t("application:modals.overwrite")}
      showCancel
      onAccept={onAccept}
      secondaryAction={
        <Button variant={"contained"} onClick={onSaveAs} color="primary">
          {t("modals.saveAs")}
        </Button>
      }
      dialogProps={{
        open: open ?? false,
        onClose: onClose,
        fullWidth: true,
        maxWidth: "sm",
        sx: {
          "& .MuiDialogActions-root": { flexWrap: "wrap", gap: 1 },
          "& .MuiDialogActions-root > :not(:first-of-type)": { ml: "auto" },
          "& .MuiDialogTitle-root": { overflowWrap: "anywhere" },
        },
      }}
    >
      <DialogContent sx={{ pb: 0 }}>
        <StyledDialogContentText sx={{ wordBreak: "normal", overflowWrap: "anywhere" }}>
          {t(identityConflict ? "fileIdentity.explanation" : "fileIdentity.versionChanged")}
        </StyledDialogContentText>
      </DialogContent>
    </DraggableDialog>
  );
};
export default StaleVersionConfirm;
