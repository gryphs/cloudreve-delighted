import CheckRounded from "@mui/icons-material/CheckRounded";
import ChevronLeft from "@mui/icons-material/ChevronLeft";
import ChevronRight from "@mui/icons-material/ChevronRight";
import Close from "@mui/icons-material/Close";
import ContentCopyOutlined from "@mui/icons-material/ContentCopyOutlined";
import ExpandMore from "@mui/icons-material/ExpandMore";
import FilterAltOutlined from "@mui/icons-material/FilterAltOutlined";
import OpenInNew from "@mui/icons-material/OpenInNew";
import {
  Accordion,
  AccordionDetails,
  AccordionSummary,
  Alert,
  Box,
  Button,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  Divider,
  IconButton,
  Link,
  Stack,
  Tooltip,
  Typography,
} from "@mui/material";
import { enqueueSnackbar } from "notistack";
import React, { ReactNode, useState } from "react";
import { useTranslation } from "react-i18next";
import { AuditRecord, PublicUser } from "../../../api/activity";
import { defaultOpts, send } from "../../../api/request";
import { useAppDispatch } from "../../../redux/hooks";
import { copyToClipboard } from "../../../util";
import { Person, Status, mono, useSubject } from "./Record";
import { AuditQuery, ChangeQuery } from "./useAudit";

type DetailsProps = {
  items: AuditRecord[];
  index: number;
  labels: Map<string, string>;
  select: (record?: AuditRecord) => void;
  change: ChangeQuery;
  refresh: () => void;
};

function UserLink({ user, id }: { user?: PublicUser; id?: number }) {
  const person = <Person user={user} id={id} />;
  return user ? (
    <Link
      href={"/profile/" + encodeURIComponent(user.id)}
      target="_blank"
      rel="noopener noreferrer"
      sx={{ display: "inline-flex", maxWidth: "100%", gap: 0.75, alignItems: "center" }}
      underline="hover"
    >
      {person}
      <OpenInNew sx={{ fontSize: 15 }} />
    </Link>
  ) : (
    person
  );
}

export default function RecordDetails({ items, index, select, labels, change, refresh }: DetailsProps) {
  const { t, i18n } = useTranslation("dashboard");
  const subject = useSubject();
  const dispatch = useAppDispatch();
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<{ id: number; message: string }>();
  const r = items[index];
  if (!r) return null;
  const report = "kind" in r;
  const title = report ? r.reason : labels.get(r.action) ?? r.action;
  const resultDescription =
    !report && r.status
      ? t(["common:errors." + r.status, "dashboard:errors." + r.status], { defaultValue: "", message: "…" })
      : "";
  const json = JSON.stringify(r, null, 2);
  const close = () => select();
  const resolve = async () => {
    if (!report || r.resolved || saving) return;
    setSaving(true);
    setSaveError(undefined);
    try {
      await dispatch(send("/admin/abuse/" + r.id, { method: "PATCH" }, { ...defaultOpts, bypassSnackbar: () => true }));
      enqueueSnackbar(t("audit.reportResolved", { id: r.id }), { variant: "success" });
      close();
      refresh();
    } catch (e) {
      setSaveError({ id: r.id, message: e instanceof Error ? e.message : t("common:unknownError") });
    } finally {
      setSaving(false);
    }
  };
  const displayTime = (value: string) =>
    new Date(value).toLocaleString(i18n.language, { dateStyle: "medium", timeStyle: "long" });
  const filterButton = (label: string, filter: Partial<AuditQuery>) => (
    <Tooltip title={t("audit.filterBy", { field: label })}>
      <span>
        <IconButton
          size="small"
          disabled={saving}
          aria-label={t("audit.filterBy", { field: label })}
          onClick={() => {
            close();
            change(filter);
          }}
        >
          <FilterAltOutlined sx={{ fontSize: 18 }} />
        </IconButton>
      </span>
    </Tooltip>
  );
  const field = (label: string, value: ReactNode, filter?: Partial<AuditQuery>, copy?: string) => (
    <Box
      sx={{
        display: "grid",
        gridTemplateColumns: { xs: "minmax(0,1fr)", sm: "125px minmax(0,1fr)" },
        gap: { xs: 0.5, sm: 2 },
        alignItems: "baseline",
      }}
    >
      <Typography component="dt" variant="body2" color="text.secondary">
        {label}
      </Typography>
      <Stack component="dd" direction="row" sx={{ m: 0, minWidth: 0 }} alignItems="center" gap={0.5}>
        <Box sx={{ minWidth: 0, flex: 1, typography: "body2", overflowWrap: "anywhere", whiteSpace: "pre-wrap" }}>
          {value}
        </Box>
        {copy && (
          <Tooltip title={t("common:copyToClipboard")}>
            <IconButton
              size="small"
              aria-label={t("common:copyToClipboard") + " " + label}
              onClick={() => copyToClipboard(copy)}
            >
              <ContentCopyOutlined sx={{ fontSize: 17 }} />
            </IconButton>
          </Tooltip>
        )}
        {filter && filterButton(label, filter)}
      </Stack>
    </Box>
  );
  return (
    <Dialog
      open
      onClose={saving ? undefined : close}
      aria-labelledby="audit-details-title"
      maxWidth={false}
      sx={{
        "& .MuiDialog-container": { justifyContent: "flex-end" },
        "& .MuiDialog-paper": {
          m: 0,
          width: 580,
          maxWidth: "100%",
          height: "100%",
          maxHeight: "100%",
          borderRadius: { xs: 0, sm: "12px 0 0 12px" },
        },
      }}
    >
      <DialogTitle
        id="audit-details-title"
        sx={{ display: "flex", alignItems: "center", gap: 0.5, pl: 2.5, pr: 1.5, py: 1.5 }}
      >
        <Typography component="span" variant="subtitle1" fontWeight={600} flex={1}>
          {t(report ? "audit.reportDetails" : "event.eventDialogTitle")} #{r.id}
        </Typography>
        <IconButton
          size="small"
          aria-label={t("audit.previousRecord")}
          disabled={index === 0 || saving}
          onClick={() => select(items[index - 1])}
        >
          <ChevronLeft />
        </IconButton>
        <IconButton
          size="small"
          aria-label={t("audit.nextRecord")}
          disabled={index >= items.length - 1 || saving}
          onClick={() => select(items[index + 1])}
        >
          <ChevronRight />
        </IconButton>
        <IconButton size="small" aria-label={t("common:close")} disabled={saving} onClick={close}>
          <Close />
        </IconButton>
      </DialogTitle>
      <DialogContent key={r.id} dividers sx={{ px: { xs: 2.5, sm: 3 }, py: 3 }}>
        <Stack gap={2.5}>
          <Box>
            <Stack direction="row" alignItems="center" flexWrap="wrap" useFlexGap gap={1.5}>
              <Status record={r} />
              <Typography variant="caption" color="text.secondary">
                {displayTime(r.created_at)}
              </Typography>
            </Stack>
            <Stack direction="row" alignItems="center" gap={1} mt={1.5}>
              <Typography variant="h6" component="h3" sx={{ fontWeight: 600, flex: 1, overflowWrap: "anywhere" }}>
                {title}
              </Typography>
              {report && filterButton(t("abuseReport.reason"), { reason: r.reason })}
            </Stack>
            {report && r.detail && (
              <Typography variant="body2" sx={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere", mt: 1 }}>
                {r.detail}
              </Typography>
            )}
          </Box>
          <Divider />
          <Stack component="dl" gap={1.75} sx={{ m: 0 }}>
            {field(
              t(report ? "abuseReport.reporter" : "event.initiator"),
              <UserLink user={r.actor_user} id={r.actor} />,
              { actor: String(r.actor ?? 0) },
            )}
            {report ? (
              <>
                {field(
                  t("audit." + r.kind),
                  <>
                    {r.target_user || r.file ? (
                      <Link
                        href={(r.kind === "user" ? "/profile/" : "/s/") + encodeURIComponent(r.target_hash)}
                        target="_blank"
                        rel="noopener noreferrer"
                        underline="hover"
                      >
                        {subject(r)} <OpenInNew sx={{ fontSize: 15, verticalAlign: "middle" }} />
                      </Link>
                    ) : (
                      subject(r)
                    )}
                    <Typography variant="caption" color="text.secondary" display="block">
                      #{r.target} · {r.target_hash}
                    </Typography>
                  </>,
                  { kind: r.kind, target: String(r.target) },
                  r.target_hash,
                )}
                {r.resolved && (
                  <>
                    <Divider />
                    {field(
                      t("audit.resolvedBy"),
                      <UserLink user={r.resolver} id={r.resolved_by} />,
                      r.resolved_by ? { resolved_by: String(r.resolved_by) } : undefined,
                    )}
                    {r.resolved_at && field(t("audit.resolvedAt"), displayTime(r.resolved_at))}
                  </>
                )}
              </>
            ) : (
              <>
                {field(
                  t("event.type"),
                  <Box component="span" sx={mono}>
                    {r.action}
                  </Box>,
                  { action: r.action },
                )}
                {!!r.target &&
                  field(
                    t("event.linkedFile"),
                    r.file ? (
                      <>
                        {r.file.name}
                        <Typography variant="caption" display="block" color="text.secondary">
                          #{r.target} · {r.file.id}
                        </Typography>
                      </>
                    ) : (
                      subject(r)
                    ),
                    { target: String(r.target) },
                    r.file?.id,
                  )}
                {field(t("audit.code"), resultDescription ? r.status + " · " + resultDescription : r.status ?? 0, {
                  code: String(r.status ?? 0),
                })}
                <Divider />
                {r.ip &&
                  field(
                    t("event.ip"),
                    <Box component="span" sx={mono}>
                      {r.ip}
                    </Box>,
                    { ip: r.ip },
                    r.ip,
                  )}
                {r.correlation_id &&
                  field(
                    t("audit.requestId"),
                    <Box component="span" sx={mono}>
                      {r.correlation_id}
                    </Box>,
                    { correlation_id: r.correlation_id },
                    r.correlation_id,
                  )}
                {r.agent && field(t("event.userAgent"), r.agent)}
              </>
            )}
          </Stack>
          <Accordion variant="outlined" disableGutters sx={{ "&:before": { display: "none" } }}>
            <AccordionSummary expandIcon={<ExpandMore />}>
              <Typography variant="body2" fontWeight={500}>
                {t("event.rawContent")}
              </Typography>
            </AccordionSummary>
            <AccordionDetails>
              <Box
                component="pre"
                sx={{
                  ...mono,
                  whiteSpace: "pre-wrap",
                  overflowWrap: "anywhere",
                  m: 0,
                  bgcolor: "action.hover",
                  borderRadius: 0.5,
                  p: 1.5,
                }}
              >
                {json}
              </Box>
              <Button
                size="small"
                sx={{ mt: 1 }}
                startIcon={<ContentCopyOutlined />}
                onClick={() => copyToClipboard(json)}
              >
                {t("audit.copyJson")}
              </Button>
            </AccordionDetails>
          </Accordion>
        </Stack>
      </DialogContent>
      {saveError?.id === r.id && (
        <Alert role="alert" severity="error" sx={{ mx: 2.5, mt: 2, overflowWrap: "anywhere" }}>
          {saveError.message}
        </Alert>
      )}
      {report && !r.resolved && (
        <DialogActions sx={{ px: 2.5, py: 2 }}>
          <Button disabled={saving} onClick={close}>
            {t("common:cancel")}
          </Button>
          <Button variant="contained" loading={saving} startIcon={<CheckRounded />} onClick={resolve}>
            {t("audit.resolve")}
          </Button>
        </DialogActions>
      )}
    </Dialog>
  );
}
