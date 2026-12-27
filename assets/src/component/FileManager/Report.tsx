import { useState, useRef, useEffect, useContext } from "react";
import { Button, Box, Chip, DialogContent, MenuItem, Stack, TextField, Typography } from "@mui/material";
import { ShoppingCartOutlined, LinkOutlined, TollOutlined } from "@mui/icons-material";
import { useTranslation } from "react-i18next";
import { Captcha, CaptchaParams } from "../Common/Captcha/Captcha";
import { useAppDispatch, useAppSelector } from "../../redux/hooks";
import { queueLoadShareInfo } from "../../redux/thunks/share";
import { send } from "../../api/request";
import { enqueueSnackbar } from "notistack";
import { Share } from "../../api/explorer";
import UserAvatar from "../Common/User/UserAvatar";
import DraggableDialog from "../Dialogs/DraggableDialog";
import { FmIndexContext } from "./FmIndexContext";
import CrUri from "../../util/uri";
import SessionManager from "../../session";

export function Report({ name, id, kind }: { name: string; id: string; kind: "user" | "share" }) {
  const { t } = useTranslation();
  const reasons = t("vas.reportReasonOptions", { returnObjects: true }) as string[];
  const [open, set] = useState(false);
  const [reason, choose] = useState(0);
  const [detail, edit] = useState("");
  const [generation, reload] = useState(0);
  const [busy, loading] = useState(false);
  const captcha = useRef<CaptchaParams>();
  const dispatch = useAppDispatch();
  const submit = async () => {
    loading(true);
    try {
      await dispatch(
        send("/abuse", { method: "POST", data: { id, kind, reason: reasons[reason], detail, ...captcha.current } }),
      );
      set(false);
      edit("");
      choose(0);
      enqueueSnackbar(t("delighted.reported"), { variant: "success" });
    } finally {
      loading(false);
      reload((x) => x + 1);
    }
  };
  return (
    <>
      <Button size="small" color="inherit" onClick={() => set(true)}>
        {t("delighted.report")}
      </Button>
      <DraggableDialog
        title={t("delighted.report")}
        showActions
        showCancel
        loading={busy}
        onAccept={submit}
        dialogProps={{ open, fullWidth: true, maxWidth: "xs", onClose: () => set(false) }}
      >
        <DialogContent>
          <Stack spacing={1.5} alignItems="start">
            <Typography fontWeight={600} variant="body2">
              {t("delighted.subject")}
            </Typography>
            <Chip
              variant="outlined"
              sx={{ maxWidth: "100%" }}
              icon={kind === "share" ? <LinkOutlined /> : undefined}
              avatar={kind === "user" ? <UserAvatar uid={id} /> : undefined}
              label={name}
            />
            <Typography fontWeight={600} variant="body2">
              {t("delighted.reason")}
            </Typography>
            <TextField fullWidth select size="small" value={reason} onChange={(e) => choose(Number(e.target.value))}>
              {reasons.map((r, i) => (
                <MenuItem key={r} value={i}>
                  {r}
                </MenuItem>
              ))}
            </TextField>
            <Typography fontWeight={600} variant="body2">
              {t("delighted.detail")}
            </Typography>
            <TextField
              fullWidth
              multiline
              rows={4}
              value={detail}
              onChange={(e) => edit(e.target.value)}
              slotProps={{ htmlInput: { maxLength: 2000, "aria-label": t("delighted.detail") } }}
            />
            <Typography fontWeight={600} variant="body2">
              {t("delighted.captcha")}
            </Typography>
            <Captcha fullWidth required generation={generation} onStateChange={(s) => (captcha.current = s)} />
          </Stack>
        </DialogContent>
      </DraggableDialog>
    </>
  );
}

export function Purchase() {
  const { t } = useTranslation();
  const [open, set] = useState(true);
  const [busy, loading] = useState(false);
  const [share, update] = useState<Share>();
  const index = useContext(FmIndexContext);
  const path = useAppSelector((s) => s.fileManager[index]?.path);
  const dispatch = useAppDispatch();
  useEffect(() => {
    let active = true;
    update(undefined);
    if (path)
      dispatch(queueLoadShareInfo(new CrUri(path)))
        .then((s) => {
          if (active) {
            update(s);
            set(true);
          }
        })
        .catch(() => {});
    return () => {
      active = false;
    };
  }, [path, dispatch]);
  const loggedIn = !!SessionManager.currentLoginOrNull();
  const price = share?.price || 0;
  const pay = async () => {
    if (!share) return;
    if (!loggedIn) {
      location.assign("/session?redirect=" + encodeURIComponent(location.pathname + location.search));
      return;
    }
    loading(true);
    try {
      await dispatch(
        send("/share/" + share.id + "/purchase", { method: "POST", data: { price, password: share.password } }),
      );
      location.reload();
    } finally {
      loading(false);
    }
  };
  const amount = (
    <Chip
      size="small"
      icon={<TollOutlined />}
      color="primary"
      variant="outlined"
      label={t("delighted.amount", { count: price })}
    />
  );
  return (
    <Box sx={{ textAlign: "center" }}>
      <ShoppingCartOutlined color="action" sx={{ fontSize: 72 }} />
      <Typography color="text.secondary">
        {price ? (
          <>
            {t("delighted.buyIntro")} {amount} {t("delighted.buySuffix")}
          </>
        ) : (
          t("delighted.needPayment")
        )}
      </Typography>
      <Button variant="contained" sx={{ mt: 3 }} disabled={!price} onClick={() => set(true)}>
        {t("delighted.buy")}
      </Button>
      <DraggableDialog
        title={t("delighted.buyTitle")}
        showActions
        showCancel
        dialogProps={{ open: open && !!price, fullWidth: true, maxWidth: "xs", onClose: () => set(false) }}
        loading={busy}
        onAccept={pay}
        okText={t(loggedIn ? "delighted.payWithPoints" : "delighted.login")}
      >
        <DialogContent>
          <Typography variant="body2">
            {t("delighted.buyIntro")} {amount} {t("delighted.buySuffix")}
          </Typography>
          {loggedIn && share?.balance !== undefined && (
            <Typography sx={{ mt: 2 }} color={share.balance < price ? "error" : "text.secondary"} variant="body2">
              {t("delighted.accountBalance", { count: share.balance })}
            </Typography>
          )}
        </DialogContent>
      </DraggableDialog>
    </Box>
  );
}
