import { Alert, Checkbox, Collapse, DialogContent, FormGroup, Stack, Tooltip } from "@mui/material";
import dayjs from "dayjs";
import duration from "dayjs/plugin/duration";
import { useState } from "react";
import { Trans, useTranslation } from "react-i18next";
import { FileResponse, Metadata } from "../../../api/explorer.ts";
import { GroupPermission } from "../../../api/user.ts";
import { setFileDeleteModal } from "../../../redux/fileManagerSlice.ts";
import { useAppDispatch, useAppSelector } from "../../../redux/hooks.ts";
import { deleteDialogPromisePool } from "../../../redux/thunks/dialog.ts";
import SessionManager from "../../../session";
import { formatDuration } from "../../../util/datetime.ts";
import { SmallFormControlLabel } from "../../Common/StyledComponents.tsx";
import DialogAccordion from "../../Dialogs/DialogAccordion.tsx";
import DraggableDialog, { StyledDialogContentText } from "../../Dialogs/DraggableDialog.tsx";

dayjs.extend(duration);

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

  const group = SessionManager.currentUserGroup();

  return (
    <DraggableDialog
      title={t("application:modals.deleteTitle")}
      showActions
      loading={loading}
      showCancel
      onAccept={onAccept}
      dialogProps={{
        open: true,
        onClose: onClose,
        fullWidth: true,
        maxWidth: "xs",
      }}
    >
      <DialogContent>
        <Stack spacing={2}>
          <StyledDialogContentText>
            {targets.length === 1 && (
              <Trans
                i18nKey={permanent ? "modals.deleteOneDescriptionHard" : "modals.deleteOneDescription"}
                ns={"application"}
                values={{
                  name: targets[0].name,
                }}
                components={[<strong key={0} />]}
              />
            )}
            {targets.length > 1 &&
              t(
                permanent
                  ? "application:modals.deleteMultipleDescriptionHard"
                  : "application:modals.deleteMultipleDescription",
                {
                  num: targets.length,
                },
              )}
            <Collapse in={!permanent}>
              <Alert sx={{ mt: 1 }} severity="info">
                <Trans
                  i18nKey="application:modals.trashRetention"
                  ns={"application"}
                  values={{ num: formatDuration(dayjs.duration((group?.trash_retention ?? 0) * 1000)) }}
                  components={[<strong key={0} />]}
                />
              </Alert>
            </Collapse>
          </StyledDialogContentText>
          {showAdvanceOptions && (
            <DialogAccordion title={t("application:modals.advanceOptions")}>
              <FormGroup>
                <Collapse in={showSkipSoftDeleteOption} unmountOnExit>
                  <Tooltip title={t("application:modals.skipSoftDeleteDes")}>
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
                  </Tooltip>
                </Collapse>
                <Collapse in={showUnlinkOption} unmountOnExit>
                  <Tooltip title={t("application:modals.unlinkOnlyDes")}>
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
                  </Tooltip>
                </Collapse>
              </FormGroup>
            </DialogAccordion>
          )}
        </Stack>
      </DialogContent>
    </DraggableDialog>
  );
}
