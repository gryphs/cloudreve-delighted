import { useCallback, useEffect, useState } from "react";
import { DialogContent, IconButton, Menu, MenuItem, TextField, Tooltip } from "@mui/material";
import Check from "@mui/icons-material/Check";
import CleaningServicesOutlined from "@mui/icons-material/CleaningServicesOutlined";
import StorageOutlined from "@mui/icons-material/StorageOutlined";
import { useTranslation } from "react-i18next";
import { enqueueSnackbar } from "notistack";
import { send } from "../../api/request";
import { FileType } from "../../api/explorer";
import { setFileControlDialog } from "../../redux/globalStateSlice";
import { useAppDispatch, useAppSelector } from "../../redux/hooks";
import Access, { Rules } from "./Access";
import Activity from "./Activity";
import CrUri, { Filesystem } from "../../util/uri";
import { RadiusFrame } from "../Frame/RadiusFrame";
import DraggableDialog from "../Dialogs/DraggableDialog";

type Control = { policy?: string; policies: Record<string, string>; access?: Rules };
export default function Controls() {
  const parent = useAppSelector((s) => s.fileManager[0]?.list?.parent);
  const action = useAppSelector((s) => s.globalState.fileControlDialog);
  const file = action?.files[0];
  const [menu, anchor] = useState<HTMLElement | null>(null);
  const [info, update] = useState<Control>();
  const [directory, change] = useState<Control>();
  const [busy, loading] = useState(false);
  const dispatch = useAppDispatch();
  const { t } = useTranslation();
  const read = useCallback((uri: string) => dispatch(send<Control>("/file/controls", { params: { uri } })), [dispatch]);
  const close = useCallback(() => dispatch(setFileControlDialog(undefined)), [dispatch]);
  useEffect(() => {
    let active = true;
    update(undefined);
    if (action && file && action.type !== "activity") {
      read(file.path)
        .then((r) => {
          if (active) update(action.type === "transfer" ? { policies: r.policies } : r);
        })
        .catch(() => {
          if (active) close();
        });
    }
    return () => {
      active = false;
    };
  }, [action, file, read, close]);
  useEffect(() => {
    let active = true;
    change(undefined);
    anchor(null);
    if (parent?.owned && !parent.metadata?.["sys:shared_redirect"] && new CrUri(parent.path).fs() === Filesystem.my) {
      read(parent.path)
        .then((r) => {
          if (active) change(r);
        })
        .catch(() => {});
    }
    return () => {
      active = false;
    };
  }, [parent?.path, parent?.owned, read]);
  const save = async (uri: string, data: object) => {
    loading(true);
    try {
      if (action?.type === "transfer") {
        await dispatch(
          send("/workflow/relocate", {
            method: "POST",
            data: { src: action.files.map((f) => f.path), dst_policy_id: info?.policy },
          }),
        );
        enqueueSnackbar(t("delighted.transferCreated"), { variant: "success" });
      } else {
        await dispatch(send("/file/controls", { method: "PATCH", data: { uri, ...data } }));
        enqueueSnackbar(t("delighted.saved"), { variant: "success" });
        if (parent?.path === uri) change(await read(uri));
      }
      close();
    } catch {
      // send displays the failure, leaving the form open for another attempt.
    } finally {
      loading(false);
    }
  };
  const permissions = action?.type === "permissions";
  return (
    <>
      {directory && parent && Object.keys(directory.policies).length > 1 && (
        <>
          <RadiusFrame withBorder sx={{ display: "flex", flexShrink: 0 }}>
            <Tooltip title={t("delighted.directoryPolicy")}>
              <IconButton
                sx={{ width: 42, borderRadius: "inherit", color: "text.primary" }}
                disabled={busy}
                aria-label={t("delighted.directoryPolicy")}
                onClick={(e) => anchor(e.currentTarget)}
              >
                <StorageOutlined fontSize="small" />
              </IconButton>
            </Tooltip>
          </RadiusFrame>
          <Menu open={!!menu} anchorEl={menu} onClose={() => anchor(null)}>
            {Object.entries({ "": t("delighted.inherit"), ...directory.policies }).map(([id, name]) => (
              <MenuItem
                selected={id === (directory.policy ?? "")}
                key={id}
                onClick={() => {
                  anchor(null);
                  save(parent.path, { policy: id });
                }}
              >
                <Check
                  fontSize="small"
                  sx={{ mr: 1, visibility: id === (directory.policy ?? "") ? "visible" : "hidden" }}
                />
                {name}
              </MenuItem>
            ))}
          </Menu>
        </>
      )}
      {action && file && (action.type === "activity" || info) && (
        <DraggableDialog
          title={t(action.type === "transfer" ? "delighted.transfer" : "fileManager." + action.type)}
          dialogProps={{
            open: true,
            fullWidth: true,
            maxWidth: action.type === "activity" ? "sm" : "xs",
            onClose: close,
          }}
          loading={busy}
          showActions={action.type !== "activity"}
          showCancel
          disabled={!permissions && !info?.policy}
          secondaryAction={
            permissions && (
              <Tooltip title={t("modals.clearPermissions")}>
                <IconButton aria-label={t("modals.clearPermissions")} onClick={() => update({ ...info!, access: {} })}>
                  <CleaningServicesOutlined fontSize="small" />
                </IconButton>
              </Tooltip>
            )
          }
          onAccept={() => save(file.path, permissions ? { access: info?.access ?? {} } : { policy: info?.policy })}
        >
          <DialogContent sx={{ pb: action.type === "activity" ? 2 : 0 }}>
            {action.type === "activity" ? (
              <Activity file={file.id} uri={file.owned ? undefined : file.path} />
            ) : permissions ? (
              <Access
                value={info!.access}
                single={file.type === FileType.file}
                change={(access) => update({ ...info!, access })}
              />
            ) : (
              <TextField
                sx={{ mt: 1 }}
                fullWidth
                select
                label={t("delighted.policy")}
                helperText={t("delighted.transferInfo")}
                value={info!.policy ?? ""}
                onChange={(e) => update({ ...info!, policy: e.target.value })}
              >
                {Object.entries(info!.policies).map(([id, name]) => (
                  <MenuItem key={id} value={id}>
                    {name}
                  </MenuItem>
                ))}
              </TextField>
            )}
          </DialogContent>
        </DraggableDialog>
      )}
    </>
  );
}
