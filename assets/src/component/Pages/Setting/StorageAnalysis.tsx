import DeleteOutlineRounded from "@mui/icons-material/DeleteOutlineRounded";
import DonutLargeRounded from "@mui/icons-material/DonutLargeRounded";
import { Alert, Box, Button, Stack, Typography } from "@mui/material";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Link } from "react-router-dom";
import { getStorageUsage, StorageUsage } from "../../../api/workspace";
import { affects, useFileChanges } from "../../../hooks/useFileChanges";
import { defaultTrashPath } from "../../../hooks/useNavigation";
import { useAppDispatch } from "../../../redux/hooks";
import { updateUserCapacity } from "../../../redux/thunks/filemanager";
import SessionManager from "../../../session";
import { sizeToString } from "../../../util";
import LoadingCircle from "../../Common/LoadingCircle";

export default function StorageAnalysis({ accountId }: { accountId: string }) {
  const { t } = useTranslation();
  const dispatch = useAppDispatch();
  const [usage, setUsage] = useState<StorageUsage>();
  const [status, setStatus] = useState<"idle" | "loading" | "failed">("idle");
  const pending = useRef<AbortController>();
  useEffect(() => () => pending.current?.abort(), []);

  const [revision, setRevision] = useState(0);
  const dirty = useRef(false);
  useFileChanges((changes) => {
    if ((usage || pending.current) && affects(changes, undefined, "storage", "files")) setRevision((n) => n + 1);
  });

  const analyze = async (background = false) => {
    const sameAccount = () => SessionManager.currentLoginOrNull()?.user.id === accountId;
    if (!sameAccount()) return;
    if (pending.current) {
      if (background) dirty.current = true;
      return;
    }
    const controller = new AbortController();
    pending.current = controller;
    const current = () => !controller.signal.aborted && sameAccount();
    if (!background) {
      setStatus("loading");
      setUsage(undefined);
      dispatch(updateUserCapacity(0, true));
    }
    try {
      const result = await dispatch(getStorageUsage(controller.signal));
      if (!current()) return;
      const { current_bytes, history_bytes, auxiliary_bytes, history_count } = result;
      if (![current_bytes, history_bytes, auxiliary_bytes, history_count].every((n) => Number.isInteger(n) && n >= 0)) {
        throw new Error();
      }
      setUsage(result);
      setStatus("idle");
    } catch {
      if (current() && !background) setStatus("failed");
    } finally {
      pending.current = undefined;
      if (dirty.current && current()) {
        dirty.current = false;
        setRevision((n) => n + 1);
      }
    }
  };

  // Detailed storage analysis is opt-in and potentially expensive.
  useEffect(() => {
    if (!revision) return;
    const timer = window.setTimeout(() => {
      void analyze(true);
    }, 800);
    return () => window.clearTimeout(timer);
  }, [revision]);

  return (
    <Box>
      <Stack direction="row" gap={1} flexWrap="wrap">
        <Button
          startIcon={<DonutLargeRounded />}
          variant="outlined"
          onClick={() => analyze()}
          disabled={status === "loading"}
          sx={{ textTransform: "none" }}
        >
          {t(usage ? "storageUsage.refreshAnalysis" : "storageUsage.analyze")}
        </Button>
        <Button
          component={Link}
          to={`/home?path=${encodeURIComponent(defaultTrashPath)}`}
          startIcon={<DeleteOutlineRounded />}
          sx={{ textTransform: "none" }}
        >
          {t("navbar.trash")}
        </Button>
      </Stack>
      {status === "loading" && <LoadingCircle sx={{ mt: 2 }} aria-label={t("storageUsage.analyze")} />}
      {status === "failed" && (
        <Alert sx={{ mt: 2 }} severity="error" action={<Button onClick={() => analyze()}>{t("uploader.retry")}</Button>}>
          {t("storageUsage.analysisError")}
        </Alert>
      )}
      <Box aria-live="polite">
        {usage && (
          <Box
            className="delighted-enter"
            component="dl"
            sx={{
              display: "grid",
              gridTemplateColumns: "repeat(auto-fit, minmax(min(120px, 100%), 1fr))",
              gap: 1.5,
              my: 1.5,
              p: 2,
              borderRadius: 2,
              bgcolor: "action.hover",
            }}
          >
            {(
              [
                ["current", usage.current_bytes],
                ["versions", usage.history_bytes],
                ["auxiliary", usage.auxiliary_bytes],
                ["versionCount", usage.history_count],
              ] as const
            ).map(([label, amount]) => (
              <Box key={label} sx={{ minWidth: 0, overflowWrap: "anywhere" }}>
                <Typography component="dt" variant="caption" color="text.secondary">
                  {t(`storageUsage.${label}`)}
                </Typography>
                <Typography
                  component="dd"
                  title={label === "versionCount" ? undefined : `${amount.toLocaleString()} B`}
                  sx={{ m: 0, fontWeight: 600, fontVariantNumeric: "tabular-nums" }}
                >
                  {label === "versionCount" ? amount.toLocaleString() : sizeToString(amount)}
                </Typography>
              </Box>
            ))}
          </Box>
        )}
      </Box>
    </Box>
  );
}
