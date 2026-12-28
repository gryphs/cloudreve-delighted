import { Checkbox, Collapse, DialogContent, FormGroup } from "@mui/material";
import { useState } from "react";
import { Trans, useTranslation } from "react-i18next";
import { FileResponse, Metadata } from "../../../api/explorer.ts";
import { GroupPermission } from "../../../api/user.ts";
import { setFileDeleteModal } from "../../../redux/fileManagerSlice.ts";
import { useAppDispatch, useAppSelector } from "../../../redux/hooks.ts";
import { deleteDialogPromisePool } from "../../../redux/thunks/dialog.ts";
import SessionManager from "../../../session";
import { SmallFormControlLabel } from "../../Common/StyledComponents.tsx";
import DialogAccordion from "../../Dialogs/DialogAccordion.tsx";
import DraggableDialog from "../../Dialogs/DraggableDialog.tsx";

export interface DeleteOption {
  unlink?: boolean;
  skip_soft_delete?: boolean;
}
export default function DeleteConfirmation() {
  const open = useAppSelector((state) => state.fileManager[0].deleteFileModalOpen);
  const targets = useAppSelector((state) => state.fileManager[0].deleteFileModalSelected);
  const promiseId = useAppSelector((state) => state.fileManager[0].deleteFileModalPromiseId);
  if (!open || !promiseId || !targets?.length) return null;
  // Remount the advanced options and their accordion for every confirmation.
  return <DeletePrompt key={promiseId} targets={targets} promiseId={promiseId} />;
}

function DeletePrompt({ targets, promiseId }: { targets: FileResponse[]; promiseId: string }) {
  const { t } = useTranslation();
  const dispatch = useAppDispatch();

  const [unlink, setUnlink] = useState(false);
  const [skipSoftDelete, setSkipSoftDelete] = useState(false);

  const loading = useAppSelector((state) => state.fileManager[0].deleteFileModalLoading);
  const hasTrashFiles = targets.some((target) => !!target.metadata?.[Metadata.restore_uri]);
  const permanent = hasTrashFiles || skipSoftDelete;
  const onClose = () => {
    if (loading) return;
    dispatch(
      setFileDeleteModal({
        index: 0,
        value: [false, undefined, undefined, false],
      }),
    );
    deleteDialogPromisePool[promiseId]?.reject("cancel");
  };
  const onAccept = () => {
    if (loading) return;
    deleteDialogPromisePool[promiseId]?.resolve({
      unlink:
        permanent && unlink && SessionManager.currentUserGroupPermission().enabled(GroupPermission.advance_delete),
      skip_soft_delete: permanent,
    });
  };

  const permission = SessionManager.currentUserGroupPermission();
  const showSkipSoftDeleteOption = !hasTrashFiles;
  const showUnlinkOption = permanent && permission.enabled(GroupPermission.advance_delete);
  const showAdvanceOptions = showUnlinkOption || showSkipSoftDeleteOption;

  const title =
    targets.length === 1 ? (
      <Trans
        ns="application"
        i18nKey={permanent ? "modals.deleteOneDescriptionHard" : "modals.deleteOneDescription"}
        values={{ name: targets[0].name }}
        components={[<bdi key={0} />]}
      />
    ) : (
      t(permanent ? "modals.deleteMultipleDescriptionHard" : "modals.deleteMultipleDescription", {
        num: targets.length,
      })
    );

  return (
    <DraggableDialog
      title={title}
      showActions
      loading={loading}
      showCancel
      onAccept={onAccept}
      dialogProps={{
        className: "delighted-interactions",
        open: true,
        onClose: onClose,
        fullWidth: true,
        maxWidth: "xs",
        "aria-labelledby": "draggable-dialog-title",
        sx: { "& .MuiDialogTitle-root": { overflowWrap: "anywhere" } },
      }}
    >
      {showAdvanceOptions && (
        <DialogContent>
          <DialogAccordion title={t("application:modals.advanceOptions")}>
            <FormGroup>
              <Collapse in={showSkipSoftDeleteOption} unmountOnExit>
                <SmallFormControlLabel
                  control={
                    <Checkbox
                      size="small"
                      disabled={loading || !showSkipSoftDeleteOption}
                      onChange={(e) => {
                        setSkipSoftDelete(e.target.checked);
                        if (!e.target.checked) setUnlink(false);
                      }}
                      checked={skipSoftDelete}
                    />
                  }
                  label={t("application:modals.skipSoftDelete")}
                />
              </Collapse>
              <Collapse in={showUnlinkOption} unmountOnExit>
                <SmallFormControlLabel
                  control={
                    <Checkbox
                      size="small"
                      disabled={loading || !showUnlinkOption}
                      onChange={(e) => setUnlink(e.target.checked)}
                      checked={showUnlinkOption && unlink}
                    />
                  }
                  label={t("application:modals.unlinkOnly")}
                />
              </Collapse>
            </FormGroup>
          </DialogAccordion>
        </DialogContent>
      )}
    </DraggableDialog>
  );
}
