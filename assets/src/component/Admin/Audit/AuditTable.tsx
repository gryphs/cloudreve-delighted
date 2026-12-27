import ChevronRight from "@mui/icons-material/ChevronRight";
import ContentCopyOutlined from "@mui/icons-material/ContentCopyOutlined";
import LinkOutlined from "@mui/icons-material/LinkOutlined";
import PersonOutline from "@mui/icons-material/PersonOutline";
import {
  Box,
  ButtonBase,
  IconButton,
  Skeleton,
  Stack,
  Table,
  TableBody,
  TableCell,
  TableContainer,
  TableHead,
  TableRow,
  TableSortLabel,
  Tooltip,
  Typography,
} from "@mui/material";
import React, { ReactNode, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { AuditPage, AuditRecord } from "../../../api/activity";
import { copyToClipboard } from "../../../util";
import FileTypeIcon from "../../FileManager/Explorer/FileTypeIcon";
import { Person, Status, mono, useSubject } from "./Record";
import { AuditQuery, ChangeQuery } from "./useAudit";

type TableProps = {
  reports: boolean;
  loading: boolean;
  query: AuditQuery;
  change: ChangeQuery;
  data?: AuditPage;
  labels: Map<string, string>;
  select: (record: AuditRecord) => void;
  notice?: ReactNode;
};

interface Column {
  field: string;
  label: string;
  width?: number | string;
  sortable?: boolean;
  cell: (record: AuditRecord) => ReactNode;
}

function clientName(agent: string) {
  const match = agent.match(/(Edg|OPR|Firefox|FxiOS|CriOS)\/(\d+)/) ?? agent.match(/(Chrome|Version)\/(\d+)/);
  if (!match) return agent;
  const names: Record<string, string> = {
    Edg: "Edge",
    OPR: "Opera",
    FxiOS: "Firefox",
    CriOS: "Chrome",
    Version: "Safari",
  };
  return (names[match[1]] ?? match[1]) + " " + match[2];
}

export default function AuditTable({ reports, query, change, loading, data, labels, select, notice }: TableProps) {
  const { t, i18n } = useTranslation("dashboard");
  const subject = useSubject();
  const container = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  useEffect(() => {
    const observer = new ResizeObserver(([entry]) => setWidth(entry.contentRect.width));
    observer.observe(container.current!);
    return () => observer.disconnect();
  }, []);
  useEffect(() => {
    container.current?.scrollTo(0, 0);
  }, [data]);
  const date = useMemo(
    () => new Intl.DateTimeFormat(i18n.language, { day: "numeric", month: "short", year: "numeric" }),
    [i18n.language],
  );
  const time = useMemo(
    () =>
      new Intl.DateTimeFormat(i18n.language, {
        hour: "2-digit",
        minute: "2-digit",
        second: "2-digit",
        hourCycle: "h23",
      }),
    [i18n.language],
  );
  const compact = width < 600;
  const narrow = width < 450;
  const shortDate = useMemo(
    () => new Intl.DateTimeFormat(i18n.language, { day: "numeric", month: "short" }),
    [i18n.language],
  );
  const showID = width >= 820;
  const showSubject = width >= 755;
  const showSource = width >= 805;
  const timestamp = (value: string) => {
    const when = new Date(value);
    return (
      <Box component="time" dateTime={value} title={when.toLocaleString(i18n.language, { timeZoneName: "short" })}>
        {date.format(when)}
        <Typography variant="caption" color="text.secondary" display="block">
          {time.format(when)}
        </Typography>
      </Box>
    );
  };
  const columns: Column[] = [];
  if (showID)
    columns.push({
      field: "id",
      label: "ID",
      width: Math.max(74, 36 + String(data?.snapshot ?? 0).length * 8),
      sortable: true,
      cell: (r) => (
        <Typography variant="body2" color="text.secondary" noWrap sx={{ fontSize: 13 }} title={String(r.id)}>
          #{r.id}
        </Typography>
      ),
    });
  if (!narrow)
    columns.push({
      field: "created_at",
      label: t("event.datetime"),
      width: 128,
      sortable: true,
      cell: (r) => timestamp(r.created_at),
    });
  columns.push({
    field: reports ? "reason" : "action",
    label: t(reports ? "abuseReport.reason" : "event.event"),
    sortable: true,
    cell: (r) => {
      const title = "kind" in r ? r.reason : labels.get(r.action) ?? r.action;
      const info =
        "kind" in r ? (!showSubject ? subject(r) : r.detail) : subject(r) || (r.action !== title ? r.action : "");
      return (
        <Box minWidth={0}>
          <ButtonBase
            aria-haspopup="dialog"
            aria-label={t("audit.open", { id: r.id, name: title })}
            sx={{
              maxWidth: "100%",
              justifyContent: "start",
              borderRadius: 0.25,
              "&.Mui-focusVisible": { outline: "2px solid", outlineColor: "primary.main" },
            }}
          >
            <Typography component="span" variant="body2" fontWeight={500} noWrap title={title}>
              {title}
            </Typography>
          </ButtonBase>
          {info && (
            <Stack direction="row" alignItems="center" gap={0.5} color="text.secondary">
              {"action" in r && r.file && (
                <FileTypeIcon fileType={r.file.type} name={r.file.name} sx={{ fontSize: 15 }} />
              )}
              <Typography variant="caption" noWrap title={info}>
                {info}
              </Typography>
            </Stack>
          )}
          {compact && (
            <Stack direction="row" gap={0.5} color="text.secondary">
              <Typography variant="caption" noWrap>
                {r.actor_user?.nickname || (r.actor ? "#" + r.actor : t("audit.guest"))}
              </Typography>
              {narrow && (
                <Typography component="time" dateTime={r.created_at} variant="caption" flexShrink={0}>
                  · {shortDate.format(new Date(r.created_at))} {time.format(new Date(r.created_at))}
                </Typography>
              )}
            </Stack>
          )}
        </Box>
      );
    },
  });
  if (reports && showSubject)
    columns.push({
      field: "kind",
      label: t("application:delighted.subject"),
      width: "20%",
      sortable: true,
      cell: (r) =>
        "kind" in r && (
          <Stack direction="row" alignItems="center" gap={1}>
            {r.kind === "share" ? (
              <LinkOutlined fontSize="small" color="action" />
            ) : (
              <PersonOutline fontSize="small" color="action" />
            )}
            <Box minWidth={0}>
              <Typography variant="body2" noWrap title={subject(r)}>
                {subject(r)}
              </Typography>
              <Typography variant="caption" display="block" color="text.secondary" noWrap>
                {t("audit." + r.kind)} · #{r.target}
              </Typography>
            </Box>
          </Stack>
        ),
    });
  if (!compact)
    columns.push({
      field: "actor",
      label: t(reports ? "abuseReport.reporter" : "event.initiator"),
      width: width < 805 ? 135 : "16%",
      sortable: true,
      cell: (r) => <Person id={r.actor} user={r.actor_user} />,
    });
  if (!reports && showSource)
    columns.push({
      field: "ip",
      label: t("audit.source"),
      width: "16%",
      sortable: true,
      cell: (r) =>
        "action" in r && (
          <>
            <Typography variant="body2" sx={mono} noWrap title={r.ip}>
              {r.ip || "—"}
            </Typography>
            {r.agent && (
              <Typography variant="caption" display="block" noWrap color="text.secondary" title={r.agent}>
                {clientName(r.agent)}
              </Typography>
            )}
          </>
        ),
    });
  if (!reports && width >= 1000)
    columns.push({
      field: "correlation_id",
      label: t("audit.requestId"),
      width: "15%",
      cell: (r) =>
        "action" in r && r.correlation_id ? (
          <Stack direction="row" alignItems="center" gap={0.5}>
            <Typography variant="body2" noWrap sx={mono} title={r.correlation_id}>
              {r.correlation_id}
            </Typography>
            <Tooltip title={t("audit.copyRequest")}>
              <IconButton
                size="small"
                aria-label={t("audit.copyRequest")}
                onClick={(e) => {
                  e.stopPropagation();
                  copyToClipboard(r.correlation_id!);
                }}
              >
                <ContentCopyOutlined sx={{ fontSize: 15 }} />
              </IconButton>
            </Tooltip>
          </Stack>
        ) : (
          "—"
        ),
    });
  if (reports && width >= 1000 && (query.status === "resolved" || query.order_by === "resolved_at"))
    columns.push({
      field: "resolved_at",
      label: t("audit.resolvedAt"),
      width: 128,
      sortable: true,
      cell: (r) => ("kind" in r && r.resolved_at ? timestamp(r.resolved_at) : "—"),
    });
  columns.push({
    field: reports ? "resolved" : "status",
    label: t(reports ? "user.status" : "audit.outcome"),
    width: compact ? 114 : 120,
    sortable: true,
    cell: (r) => (
      <>
        <Status record={r} />
        {"action" in r && !!r.status && (
          <Typography variant="caption" display="block" color="text.secondary" sx={{ ml: 1 }}>
            {r.status}
          </Typography>
        )}
        {"kind" in r && r.resolved && !!r.resolved_by && (
          <Typography variant="caption" display="block" noWrap color="text.secondary" sx={{ ml: 1 }}>
            {r.resolver?.nickname || "#" + r.resolved_by}
          </Typography>
        )}
      </>
    ),
  });
  if (!compact)
    columns.push({
      field: "open",
      label: "",
      width: 36,
      cell: () => <ChevronRight color="action" sx={{ fontSize: 18, verticalAlign: "middle" }} />,
    });

  const sort = (order_by: string) => {
    const descending =
      query.order_by === order_by
        ? query.order_direction === "asc"
        : ["created_at", "resolved_at", "id"].includes(order_by);
    change({ order_by, order_direction: descending ? "desc" : "asc" });
  };
  return (
    <TableContainer ref={container} sx={{ flex: 1, minHeight: 175 }}>
      <Table
        size="small"
        stickyHeader
        aria-label={t(reports ? "nav.abuseReport" : "nav.events")}
        aria-busy={loading}
        sx={{
          tableLayout: "fixed",
          fontVariantNumeric: "tabular-nums",
          "& .MuiTableCell-root": { px: 1.25, py: 1.1, "&:first-of-type": { pl: compact ? 1.5 : 2 } },
          "& .MuiTableCell-head": {
            backgroundColor: (theme) =>
              theme.palette.mode === "dark" ? theme.palette.grey[900] : theme.palette.grey[50],
            fontSize: 13,
            fontWeight: 500,
            color: "text.secondary",
            py: 1,
          },
          "& .MuiTableRow-hover": { cursor: "pointer", "&:hover .MuiButtonBase-root": { color: "primary.main" } },
        }}
      >
        <TableHead>
          <TableRow>
            {columns.map((col) => {
              const active = query.order_by === col.field;
              return (
                <TableCell key={col.field} width={col.width} sortDirection={active ? query.order_direction : false}>
                  {col.sortable ? (
                    <TableSortLabel
                      active={active}
                      direction={active ? query.order_direction : "asc"}
                      onClick={() => sort(col.field)}
                    >
                      {col.label}
                    </TableSortLabel>
                  ) : (
                    col.label
                  )}
                  {narrow && (col.field === "action" || col.field === "reason") && (
                    <TableSortLabel
                      sx={{ ml: 1.75 }}
                      active={query.order_by === "created_at"}
                      direction={query.order_by === "created_at" ? query.order_direction : "desc"}
                      onClick={() => sort("created_at")}
                    >
                      {t("event.datetime")}
                    </TableSortLabel>
                  )}
                </TableCell>
              );
            })}
          </TableRow>
        </TableHead>
        <TableBody>
          {notice ? (
            <TableRow>
              <TableCell colSpan={columns.length} sx={{ borderBottom: 0 }}>
                {notice}
              </TableCell>
            </TableRow>
          ) : loading ? (
            Array.from({ length: 6 }, (_, i) => (
              <TableRow key={i}>
                {columns.map((col) => (
                  <TableCell key={col.field}>
                    <Skeleton width="80%" height={36} />
                  </TableCell>
                ))}
              </TableRow>
            ))
          ) : (
            data?.items.map((r) => (
              <TableRow key={r.id} hover onClick={() => select(r)}>
                {columns.map((col) => (
                  <TableCell key={col.field}>{col.cell(r)}</TableCell>
                ))}
              </TableRow>
            ))
          )}
        </TableBody>
      </Table>
    </TableContainer>
  );
}
