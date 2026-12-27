import { useState, useRef, useEffect, useContext } from "react";
import { Button, Box, Chip, DialogContent, MenuItem, Stack, TextField, Typography } from "@mui/material";
import CreditCardOutlined from "@mui/icons-material/CreditCardOutlined";
import ShoppingCartOutlined from "@mui/icons-material/ShoppingCartOutlined";
import LinkOutlined from "@mui/icons-material/LinkOutlined";
import TollOutlined from "@mui/icons-material/TollOutlined";
import { useTranslation } from "react-i18next";
import { Captcha, CaptchaParams } from "../Common/Captcha/Captcha";
import { useAppDispatch, useAppSelector } from "../../redux/hooks";
import { queueLoadShareInfo } from "../../redux/thunks/share";
import { getShareInfo } from "../../api/api";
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
  const requireCaptcha = useAppSelector((s) => s.siteConfig.basic.config.abuse_captcha !== false);
  const captcha = useRef<CaptchaParams>();
  const dispatch = useAppDispatch();
  const submit = async () => {
    if (busy) return;
    loading(true);
    try {
      await dispatch(
        send("/abuse", {
          method: "POST",
          data: { id, kind, reason: reasons[reason], detail, ...(requireCaptcha && captcha.current) },
        }),
      );
      set(false);
      edit("");
      choose(0);
      enqueueSnackbar(t("delighted.reported"), { variant: "success" });
    } catch {
      // The request handler displays the error. Preserve the report for correction.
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
            <TextField
              fullWidth
              select
              size="small"
              value={reason}
              onChange={(e) => choose(Number(e.target.value))}
              slotProps={{ select: { inputProps: { "aria-label": t("delighted.reason") } } }}
            >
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
            {requireCaptcha && (
              <>
                <Typography component="label" htmlFor="captcha" fontWeight={600} variant="body2">
                  {t("delighted.captcha")}
                </Typography>
                <Captcha
                  noLabel
                  fullWidth
                  required
                  generation={generation}
                  onStateChange={(s) => (captcha.current = s)}
                />
              </>
            )}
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
  const insufficient = loggedIn && share?.balance !== undefined && share.balance < price;
  const refreshOffer = async (item: Share) => {
    // The original response is cached. Refresh the quote without counting another visit.
    const latest = await dispatch(getShareInfo(item.id, item.password)).catch(() => undefined);
    if (!latest) return false;
    if (latest.purchased || !latest.price) location.reload();
    else update((current) => (current?.id === latest.id ? latest : current));
    return true;
  };
  const refreshBalance = async () => {
    if (!share || busy) return;
    loading(true);
    try {
      if (!(await refreshOffer(share))) enqueueSnackbar(t("delighted.quoteUnavailable"), { variant: "error" });
    } finally {
      loading(false);
    }
  };
  const gateway = async (cancel = false) => {
    if (!share?.checkout || busy) return;
    loading(true);
    try {
      const result = await dispatch(
        send<{ paid?: boolean; url?: string; cancelled?: boolean }>("/share/" + share.id + "/checkout", {
          method: "POST",
          data: {
            price,
            password: share.password,
            amount: share.checkout.amount,
            currency: share.checkout.currency,
            cancel,
          },
        }),
      );
      if (result.paid || result.cancelled) location.reload();
      else if (result.url && new URL(result.url).protocol === "https:") location.assign(result.url);
      else enqueueSnackbar(t("delighted.quoteUnavailable"), { variant: "error" });
    } catch {
      await refreshOffer(share);
    } finally {
      loading(false);
    }
  };
  const pay = async () => {
    if (!share || busy || insufficient) return;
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
    } catch {
      await refreshOffer(share);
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
        disabled={insufficient && !share?.checkout?.pending}
        onAccept={share?.checkout?.pending ? () => gateway(true) : pay}
        okText={t(
          share?.checkout?.pending
            ? "delighted.cancelCheckout"
            : loggedIn
              ? "delighted.payWithPoints"
              : "delighted.login",
        )}
      >
        <DialogContent>
          <Typography variant="body2">
            {t("delighted.buyIntro")} {amount} {t("delighted.buySuffix")}
          </Typography>
          {share?.checkout && (
            <Stack spacing={1} sx={{ mt: 2 }}>
              <Button
                disabled={busy}
                startIcon={<CreditCardOutlined />}
                onClick={() => gateway()}
                variant="outlined"
                fullWidth
              >
                {t(share.checkout.pending ? "delighted.resumeCheckout" : "delighted.payOnline")} ·{" "}
                {new Intl.NumberFormat(undefined, { style: "currency", currency: share.checkout.currency }).format(
                  share.checkout.amount / 100,
                )}
              </Button>
              {!loggedIn && (
                <Typography variant="caption" color="text.secondary">
                  {t("delighted.guestReceipt")}
                </Typography>
              )}
            </Stack>
          )}
          {loggedIn && share?.balance !== undefined && (
            <Stack direction="row" useFlexGap flexWrap="wrap" alignItems="center" spacing={1} sx={{ mt: 2 }}>
              <Typography color={insufficient ? "error" : "text.secondary"} variant="body2" role="status">
                {t(insufficient ? "delighted.insufficientBalance" : "delighted.accountBalance", {
                  count: share.balance,
                })}
              </Typography>
              {insufficient && (
                <Button size="small" sx={{ minWidth: 0 }} disabled={busy} onClick={refreshBalance}>
                  {t("fileManager.refresh")}
                </Button>
              )}
            </Stack>
          )}
        </DialogContent>
      </DraggableDialog>
    </Box>
  );
}
