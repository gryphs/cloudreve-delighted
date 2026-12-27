import CloseRounded from "@mui/icons-material/CloseRounded";
import { Box, Button, IconButton, Stack, Typography } from "@mui/material";
import { closeSnackbar, enqueueSnackbar } from "notistack";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { defaultTrashPath } from "../../../hooks/useNavigation";
import { useAppDispatch, useAppSelector } from "../../../redux/hooks";
import { showAggregatedErrorDialog } from "../../../redux/thunks/dialog";
import { navigateToPath } from "../../../redux/thunks/filemanager";
import { RecoveryResult, restoreBatch } from "../../../redux/thunks/recovery";
import SessionManager from "../../../session";
import type { RecoveryBatch } from "../../../util/recovery";

type Notice =
  | Exclude<RecoveryResult, { kind: "cancelled" | "expired" }>
  | { kind: "undo"; batch: RecoveryBatch; name?: string };
let nextId = 0;

// The receipt lives only in this notification. Each deletion has a separate
// identity even when two users or two devices delete the same path again.
export function showRecovery(notice: RecoveryResult | Notice) {
  if (!("batch" in notice)) return;
  const id = "recovery-" + ++nextId;
  enqueueSnackbar({ key: id, variant: "default", persist: true, message: <RecoveryNotice id={id} initial={notice} /> });
}

export function RecoveryNotice({ id, initial }: { id: string; initial: Notice }) {
  const { t } = useTranslation();
  const dispatch = useAppDispatch();
  const [notice, setNotice] = useState(initial);
  const [busy, setBusy] = useState(false);
  const [hover, setHover] = useState(false);
  const [focus, setFocus] = useState(false);
  const running = useRef(false);
  const { batch, kind } = notice;
  const current = useAppSelector(
    (state) =>
      state.fileManager[0].sessionRevision === batch.session &&
      SessionManager.currentLoginOrNull()?.user.id === batch.accountId,
  );
  const undo = kind === "undo";

  useEffect(() => {
    if (!current) {
      closeSnackbar(id);
      return;
    }
    if (busy || hover || focus || (kind !== "done" && !undo)) return;
    const timeout = window.setTimeout(() => closeSnackbar(id), undo ? 15000 : 5000);
    return () => window.clearTimeout(timeout);
  }, [busy, current, hover, focus, id, kind, undo]);

  if (!current) return null;
  const recover = async (chooseDirectory = false) => {
    if (running.current) return;
    running.current = true;
    setBusy(true);
    try {
      const result = await dispatch(restoreBatch(batch, chooseDirectory));
      if ("batch" in result) setNotice(result);
      if (result.kind === "expired") closeSnackbar(id);
    } finally {
      running.current = false;
      setBusy(false);
    }
  };

  const viewTrash = () => {
    if (running.current || SessionManager.currentLoginOrNull()?.user.id !== batch.accountId) return;
    dispatch(navigateToPath(0, defaultTrashPath));
    closeSnackbar(id);
  };
  const text = undo
    ? t("recovery.trashed", { num: batch.entries.length })
    : kind === "unknown"
      ? t("recovery.unconfirmed")
      : kind === "done"
        ? t("recovery.restored", { num: notice.restored })
        : notice.restored
          ? t("recovery.partial", { success: notice.restored, num: batch.entries.length })
          : t("recovery.pending", { num: batch.entries.length });

  return (
    <Box
      aria-busy={busy}
      onMouseEnter={() => setHover(true)}
      onMouseLeave={() => setHover(false)}
      onFocus={() => setFocus(true)}
      onBlur={() => setFocus(false)}
      sx={{
        maxWidth: "min(410px, calc(100vw - 72px))",
        minWidth: 0,
        "& .MuiButton-root": { minHeight: 36, textTransform: "none", maxWidth: "100%", overflowWrap: "anywhere" },
        "& .Mui-focusVisible": { outline: "2px solid currentColor", outlineOffset: -2 },
      }}
    >
      <Stack direction="row" gap={1} alignItems="center" flexWrap="wrap">
        <Box sx={{ minWidth: 0, flex: "1 1 124px" }}>
          {undo && notice.name && (
            <Typography title={notice.name} noWrap variant="caption" component="div" sx={{ opacity: 0.85 }}>
              {notice.name}
            </Typography>
          )}
          <Typography role="status" variant="body2" sx={{ overflowWrap: "anywhere" }}>
            {text}
          </Typography>
        </Box>
        {undo && (
          <Button color="inherit" disabled={busy} onClick={() => recover()}>
            {t("recovery.undo")}
          </Button>
        )}
        <IconButton
          color="inherit"
          aria-label={t("common:close")}
          disabled={busy}
          onClick={() => closeSnackbar(id)}
          size="small"
        >
          <CloseRounded fontSize="small" />
        </IconButton>
      </Stack>
      {(kind === "remaining" || kind === "unknown") && (
        <Stack direction="row" flexWrap="wrap" gap={0.5} mt={0.5}>
          {kind === "remaining" && (
            <>
              <Button color="inherit" disabled={busy} onClick={() => recover()}>
                {t("fileManager.restore")}
              </Button>
              <Button color="inherit" disabled={busy} variant="outlined" onClick={() => recover(true)}>
                {t("recovery.restoreTo")}
              </Button>
            </>
          )}
          <Button color="inherit" disabled={busy} onClick={viewTrash}>
            {t("recovery.viewTrash")}
          </Button>
          {notice.details && (
            <Button
              color="inherit"
              disabled={busy}
              onClick={() => dispatch(showAggregatedErrorDialog(notice.details!))}
            >
              {t("common:errorDetails")}
            </Button>
          )}
        </Stack>
      )}
    </Box>
  );
}
