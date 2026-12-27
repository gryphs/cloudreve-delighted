import { useState, useRef, useEffect } from "react";
import {
  Button,
  Chip,
  Dialog,
  DialogTitle,
  DialogContent,
  DialogActions,
  MenuItem,
  Stack,
  TextField,
  Typography,
} from "@mui/material";
import { Captcha, CaptchaParams } from "../Common/Captcha/Captcha";
import { useAppDispatch } from "../../redux/hooks";
import { send } from "../../api/request";
import { enqueueSnackbar } from "notistack";
import { Share } from "../../api/explorer";
import SessionManager from "../../session";
export function Report({ name, id, kind }: { name: string; id: string; kind: string }) {
  const [open, set] = useState(false),
    [reason, choose] = useState("侵权"),
    [detail, edit] = useState(""),
    [generation, reload] = useState(0);
  const captcha = useRef<CaptchaParams>();
  const dispatch = useAppDispatch();
  return (
    <>
      <Button size="small" color="inherit" onClick={() => set(true)}>
        举报滥用
      </Button>
      <Dialog fullWidth maxWidth="xs" open={open} onClose={() => set(false)}>
        <DialogTitle>举报滥用</DialogTitle>
        <DialogContent>
          <Stack spacing={2} alignItems="start">
            <Typography variant="body2">举报对象</Typography>
            <Chip label={name} />
            <TextField fullWidth select label="原因" value={reason} onChange={(e) => choose(e.target.value)}>
              {["侵权", "垃圾信息", "欺诈", "违法内容", "其他"].map((r) => (
                <MenuItem key={r} value={r}>
                  {r}
                </MenuItem>
              ))}
            </TextField>
            <TextField
              fullWidth
              multiline
              rows={4}
              label="补充说明"
              value={detail}
              onChange={(e) => edit(e.target.value)}
              slotProps={{ htmlInput: { maxLength: 2000 } }}
            />
            <Captcha fullWidth required generation={generation} onStateChange={(s) => (captcha.current = s)} />
          </Stack>
        </DialogContent>
        <DialogActions>
          <Button onClick={() => set(false)}>取消</Button>
          <Button
            variant="contained"
            onClick={async () => {
              try {
                await dispatch(
                  send("/abuse", { method: "POST", data: { id, kind, reason, detail, ...captcha.current } }),
                );
                set(false);
                edit("");
                enqueueSnackbar("已提交举报", { variant: "success" });
              } finally {
                reload((x) => x + 1);
              }
            }}
          >
            确定
          </Button>
        </DialogActions>
      </Dialog>
    </>
  );
}
export function Purchase({ share }: { share: Share }) {
  const [open, set] = useState(true);
  const dispatch = useAppDispatch();
  useEffect(() => {
    const show = () => set(true);
    window.addEventListener("cloudreve-purchase", show);
    return () => window.removeEventListener("cloudreve-purchase", show);
  }, []);
  if (!share.price || share.purchased || !share.unlocked) return null;
  return (
    <>
      <Dialog open={open} onClose={() => set(false)} fullWidth maxWidth="xs">
        <DialogTitle>购买分享链接</DialogTitle>
        <DialogContent>
          此分享链接需要支付 <Chip color="primary" variant="outlined" label={share.price + " 积分"} /> 购买后访问
        </DialogContent>
        <DialogActions>
          <Button onClick={() => set(false)}>取消</Button>
          {SessionManager.currentLoginOrNull() ? (
            <Button
              variant="contained"
              onClick={async () => {
                await dispatch(
                  send("/share/" + share.id + "/purchase", {
                    method: "POST",
                    data: { price: share.price, password: share.password },
                  }),
                );
                location.reload();
              }}
            >
              使用积分支付
            </Button>
          ) : (
            <Button href={"/session?redirect=" + encodeURIComponent(location.pathname + location.search)}>登录</Button>
          )}
        </DialogActions>
      </Dialog>
    </>
  );
}
