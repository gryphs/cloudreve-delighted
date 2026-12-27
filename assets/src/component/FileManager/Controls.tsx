import { useEffect, useState } from "react";
import { Button, Dialog, DialogActions, DialogContent, DialogTitle, Menu, MenuItem, TextField } from "@mui/material";
import { Check, StorageOutlined } from "@mui/icons-material";
import { send } from "../../api/request";
import { FileResponse, FileType } from "../../api/explorer";
import { useAppDispatch, useAppSelector } from "../../redux/hooks";
import Access, { Rules } from "./Access";
import Activity from "./Activity";
import CrUri, { Filesystem } from "../../util/uri";
import { enqueueSnackbar } from "notistack";

type Control = { policy?: string; policies: Record<string, string>; access?: Rules };
type Action = { file: FileResponse; files: FileResponse[]; title: string };
export function showControl(files: FileResponse[], title: string) {
  window.dispatchEvent(new CustomEvent("cloudreve-control", { detail: { file: files[0], files, title } }));
}
export default function Controls() {
  const parent = useAppSelector((s) => s.fileManager[0]?.list?.parent);
  const [action, set] = useState<Action>();
  const [menu, anchor] = useState<HTMLElement | null>(null);
  const [info, update] = useState<Control>();
  const [directory, change] = useState<Control>();
  const [busy, loading] = useState(false);
  const dispatch = useAppDispatch();
  const read = (uri: string) => dispatch(send<Control>("/file/controls", { params: { uri } }));
  useEffect(() => {
    const open = (event: Event) => {
      const a = (event as CustomEvent<Action>).detail;
      if (a.title === "活动") {
        set(a);
        return;
      }
      read(a.file.path).then((r) => {
        update(r);
        set(a);
      });
    };
    window.addEventListener("cloudreve-control", open);
    return () => window.removeEventListener("cloudreve-control", open);
  }, []);
  useEffect(() => {
    let active = true;
    change(undefined);
    if (parent?.owned && new CrUri(parent.path).fs() === Filesystem.my)
      read(parent.path)
        .then((r) => {
          if (active) change(r);
        })
        .catch(() => {});
    return () => {
      active = false;
    };
  }, [parent?.path]);
  const save = async (uri: string, data: object) => {
    loading(true);
    try {
      if (action?.title === "转移存储策略") {
        await dispatch(
          send("/workflow/relocate", {
            method: "POST",
            data: { src: action.files.map((f) => f.path), dst_policy_id: info?.policy },
          }),
        );
        enqueueSnackbar("已创建存储策略转移任务", { variant: "success" });
        set(undefined);
        return;
      }
      await dispatch(send("/file/controls", { method: "PATCH", data: { uri, ...data }, timeout: 0 }));
      enqueueSnackbar("已保存", { variant: "success" });
      set(undefined);
      if (parent?.path === uri) change(await read(uri));
    } finally {
      loading(false);
    }
  };
  const permissions = action?.title === "权限";
  return (
    <>
      {directory && parent && Object.keys(directory.policies).length > 1 && (
        <>
          <Button
            sx={{ minWidth: 40, color: "text.primary" }}
            title="目录存储策略"
            onClick={(e) => anchor(e.currentTarget)}
          >
            <StorageOutlined fontSize="small" />
          </Button>
          <Menu open={!!menu} anchorEl={menu} onClose={() => anchor(null)}>
            {Object.entries({ "": "继承上级策略", ...directory.policies }).map(([id, name]) => (
              <MenuItem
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
      {action && (
        <Dialog fullWidth maxWidth="xs" open onClose={() => !busy && set(undefined)}>
          <DialogTitle>{action.title}</DialogTitle>
          <DialogContent>
            {action.title === "活动" ? (
              <Activity file={action.file.id} />
            ) : (
              info &&
              (permissions ? (
                <Access
                  value={info.access}
                  single={action.file.type === FileType.file}
                  change={(access) => update({ ...info, access })}
                />
              ) : (
                <TextField
                  sx={{ mt: 1 }}
                  fullWidth
                  select
                  label="存储策略"
                  helperText="在后台转移当前版本，历史版本按原保留规则处理。"
                  value={info.policy ?? ""}
                  onChange={(e) => update({ ...info, policy: e.target.value })}
                >
                  {Object.entries(info.policies).map(([id, name]) => (
                    <MenuItem key={id} value={id}>
                      {name}
                    </MenuItem>
                  ))}
                </TextField>
              ))
            )}
          </DialogContent>
          <DialogActions>
            <Button disabled={busy} onClick={() => set(undefined)}>
              取消
            </Button>
            {action.title !== "活动" && (
              <Button
                variant="contained"
                disabled={busy || (!permissions && !info?.policy)}
                onClick={() =>
                  save(action.file.path, permissions ? { access: info?.access ?? {} } : { policy: info?.policy })
                }
              >
                {busy ? "处理中…" : "确定"}
              </Button>
            )}
          </DialogActions>
        </Dialog>
      )}
    </>
  );
}
