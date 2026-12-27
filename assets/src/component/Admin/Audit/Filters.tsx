import CalendarTodayOutlined from "@mui/icons-material/CalendarTodayOutlined";
import Check from "@mui/icons-material/Check";
import Close from "@mui/icons-material/Close";
import FilterListOffRounded from "@mui/icons-material/FilterListOffRounded";
import KeyboardArrowDown from "@mui/icons-material/KeyboardArrowDown";
import SearchRounded from "@mui/icons-material/SearchRounded";
import TuneRounded from "@mui/icons-material/TuneRounded";
import {
  Autocomplete,
  Badge,
  Box,
  Button,
  Chip,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  Divider,
  IconButton,
  InputAdornment,
  ListItemButton,
  MenuItem,
  Popover,
  Stack,
  Tab,
  Tabs,
  TextField,
  Tooltip,
  Typography,
  createFilterOptions,
  useMediaQuery,
} from "@mui/material";
import dayjs from "dayjs";
import React, { useState } from "react";
import { useTranslation } from "react-i18next";
import { AuditQuery, ChangeQuery, emptyFilters } from "./useAudit";

type FilterProps = {
  query: AuditQuery;
  change: ChangeQuery;
  reports: boolean;
};

export function StatusTabs({
  reports,
  query,
  change,
  counts,
  filtered,
}: FilterProps & { counts?: Record<string, number>; filtered: boolean }) {
  const { t, i18n } = useTranslation("dashboard");
  const statuses = reports ? ["all", "pending", "resolved"] : ["all", "success", "failed"];
  const compact = useMediaQuery("(max-width: 760px)");
  return (
    <Stack direction="row" alignItems="center" sx={{ borderBottom: 1, borderColor: "divider", mb: 2 }}>
      <Tabs
        aria-label={t("user.status")}
        value={query.status}
        onChange={(_, status) => change({ status })}
        sx={{ minHeight: 44, flex: 1 }}
      >
        {statuses.map((status) => (
          <Tab
            key={status}
            value={status}
            sx={{
              minHeight: 44,
              minWidth: 0,
              px: 1.75,
              py: 1,
              gap: 1,
              flexDirection: "row",
              "@container (max-width: 590px)": { px: 1, fontSize: 13, gap: 0.6 },
              "@container (max-width: 455px)": { flex: 1, flexDirection: "column", px: 0.25, gap: 0.25 },
            }}
            label={
              <>
                {t("audit." + status)}
                <Box
                  component="span"
                  title={counts?.[status]?.toLocaleString(i18n.language)}
                  sx={{
                    fontVariantNumeric: "tabular-nums",
                    bgcolor: status === query.status ? "action.selected" : "action.hover",
                    px: 0.85,
                    borderRadius: 2,
                    minWidth: 22,
                    lineHeight: "20px",
                    fontSize: 12,
                  }}
                >
                  {counts?.[status]?.toLocaleString(i18n.language, {
                    notation: compact && counts[status] >= 10000 ? "compact" : "standard",
                  }) ?? "–"}
                </Box>
              </>
            }
          />
        ))}
      </Tabs>
      {filtered && (
        <Tooltip title={t("audit.reset")}>
          <Button
            size="small"
            aria-label={t("audit.reset")}
            onClick={() => change(emptyFilters)}
            sx={{ gap: 0.75, minWidth: 36, "@container (max-width: 500px)": { "& span": { display: "none" } } }}
          >
            <FilterListOffRounded fontSize="small" />
            <span>{t("audit.reset")}</span>
          </Button>
        </Tooltip>
      )}
    </Stack>
  );
}

function DateFilter({ query, change }: Pick<FilterProps, "query" | "change">) {
  const { t } = useTranslation("dashboard");
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const [start, setStart] = useState("");
  const [end, setEnd] = useState("");
  const today = dayjs();
  const presets = [0, 1, 7, 30].map((days) => ({
    label: days === 0 ? t("audit.anyTime") : days === 1 ? t("audit.today") : t("audit.lastDays", { days }),
    start: days ? today.subtract(days - 1, "day").format("YYYY-MM-DD") : "",
    end: days ? today.format("YYYY-MM-DD") : "",
  }));
  const current = presets.find((p) => p.start === query.start && p.end === query.end);
  const label = current?.label ?? t("audit.customDates");
  const invalid = !!start && !!end && start > end;
  const apply = (start: string, end: string) => {
    change({ start, end });
    setAnchor(null);
  };
  return (
    <>
      <Button
        variant="outlined"
        color={query.start || query.end ? "primary" : "inherit"}
        startIcon={<CalendarTodayOutlined />}
        endIcon={<KeyboardArrowDown />}
        aria-label={label}
        aria-haspopup="dialog"
        aria-expanded={!!anchor}
        sx={{
          whiteSpace: "nowrap",
          px: 1.5,
          borderColor: "divider",
          "& .MuiButton-startIcon svg": { fontSize: 17 },
          "@container (max-width: 390px)": {
            px: 1.25,
            "& .MuiButton-endIcon": { display: "none" },
            "& .MuiButton-startIcon": { mr: 0.75 },
          },
          "@container (max-width: 360px)": {
            minWidth: 40,
            "& .MuiButton-startIcon": { m: 0 },
            "& .dateText": { display: "none" },
          },
        }}
        onClick={(e) => {
          setStart(query.start);
          setEnd(query.end);
          setAnchor(e.currentTarget);
        }}
      >
        <span className="dateText">{label}</span>
      </Button>
      <Popover
        open={!!anchor}
        anchorEl={anchor}
        onClose={() => setAnchor(null)}
        anchorOrigin={{ vertical: "bottom", horizontal: "right" }}
        transformOrigin={{ vertical: "top", horizontal: "right" }}
        slotProps={{ paper: { sx: { width: 300, mt: 0.5 } } }}
      >
        <Box role="dialog" aria-label={t("audit.dateRange")} sx={{ py: 1 }}>
          {presets.map((p) => (
            <ListItemButton
              key={p.label}
              selected={p === current}
              onClick={() => apply(p.start, p.end)}
              sx={{ justifyContent: "space-between", typography: "body2", px: 1.5 }}
            >
              {p.label}
              {p === current && <Check color="primary" fontSize="small" />}
            </ListItemButton>
          ))}
          <Divider sx={{ my: 1 }} />
          <Stack
            component="form"
            spacing={2}
            sx={{ p: 1.5, pb: 0.5 }}
            onSubmit={(e) => {
              e.preventDefault();
              if (!invalid) apply(start, end);
            }}
          >
            <TextField
              type="date"
              size="small"
              label={t("audit.from")}
              value={start}
              onChange={(e) => setStart(e.target.value)}
              slotProps={{ inputLabel: { shrink: true } }}
            />
            <TextField
              type="date"
              size="small"
              label={t("audit.through")}
              value={end}
              onChange={(e) => setEnd(e.target.value)}
              slotProps={{ inputLabel: { shrink: true } }}
              error={invalid}
              helperText={invalid ? t("audit.invalidRange") : undefined}
            />
            <Button type="submit" variant="contained" disabled={invalid}>
              {t("user.apply")}
            </Button>
          </Stack>
        </Box>
      </Popover>
    </>
  );
}

function TypeFilter({ reports, query, change, labels }: FilterProps & { labels: Map<string, string> }) {
  const { t, i18n } = useTranslation("dashboard");
  const sx = { width: 215, minWidth: 0, "@container (max-width: 760px)": { flex: 1 } };
  if (reports) {
    return (
      <TextField
        select
        size="small"
        value={query.kind}
        sx={sx}
        onChange={(e) => change({ kind: e.target.value as AuditQuery["kind"] })}
        slotProps={{ select: { displayEmpty: true, inputProps: { "aria-label": t("audit.kind") } } }}
      >
        <MenuItem value="">{t("audit.allKinds")}</MenuItem>
        <MenuItem value="share">{t("audit.share")}</MenuItem>
        <MenuItem value="user">{t("audit.user")}</MenuItem>
      </TextField>
    );
  }
  const label = (id: string) => labels.get(id) ?? id;
  const options = Array.from(labels.keys()).sort((a, b) => label(a).localeCompare(label(b), i18n.language));
  if (query.action && !labels.has(query.action)) options.unshift(query.action);
  return (
    <Autocomplete
      size="small"
      sx={sx}
      options={options}
      getOptionLabel={label}
      getOptionKey={(id) => id}
      value={query.action || null}
      onChange={(_, value) => change({ action: value ?? "" })}
      noOptionsText={t("audit.empty")}
      clearText={t("audit.clear")}
      filterOptions={createFilterOptions({ stringify: (id) => label(id) + " " + id })}
      slotProps={{ popper: { sx: { minWidth: "min(300px, calc(100vw - 32px))" } } }}
      renderInput={(params) => (
        <TextField
          {...params}
          placeholder={t("audit.allTypes")}
          inputProps={{ ...params.inputProps, "aria-label": t("event.type") }}
        />
      )}
      renderOption={({ key, ...props }, id) => (
        <li key={key} {...props}>
          <Box sx={{ minWidth: 0 }}>
            <Typography variant="body2">{label(id)}</Typography>
            <Typography variant="caption" color="text.secondary" sx={{ overflowWrap: "anywhere" }}>
              {id}
            </Typography>
          </Box>
        </li>
      )}
    />
  );
}

type ExtraField = "actor" | "target" | "ip" | "code" | "correlation_id" | "reason" | "resolved_by";

export function Filters({ reports, query, change, labels }: FilterProps & { labels: Map<string, string> }) {
  const { t } = useTranslation("dashboard");
  const shortPrompt = useMediaQuery("(max-width: 440px), (min-width: 600px) and (max-width: 715px)");
  const [draft, setDraft] = useState<AuditQuery>();
  const names: Record<ExtraField, string> = {
    actor: t(reports ? "abuseReport.reporterID" : "event.userID"),
    target: t(reports ? "audit.targetId" : "event.fileID"),
    ip: t("event.ip"),
    code: t("audit.code"),
    correlation_id: t("audit.requestId"),
    reason: t("abuseReport.reason"),
    resolved_by: t("audit.resolverId"),
  };
  const fields: ExtraField[] = reports
    ? ["actor", "target", "reason", "resolved_by"]
    : ["actor", "target", "ip", "correlation_id", "code"];
  const active = fields.filter((key) => query[key]);
  const searchLabel = t(reports ? "audit.searchReports" : "audit.searchEvents");
  const apply = () => {
    if (!draft) return;
    change(Object.fromEntries(fields.map((key) => [key, draft[key].trim()])));
    setDraft(undefined);
  };
  return (
    <Box sx={{ mb: 2 }}>
      <Stack
        direction="row"
        flexWrap="wrap"
        useFlexGap
        gap={1}
        sx={{
          "& .MuiOutlinedInput-root, & .MuiButton-root": { borderRadius: "8px", fontSize: 14, height: 40 },
          "& .MuiOutlinedInput-notchedOutline": { borderColor: "divider" },
        }}
      >
        <TextField
          size="small"
          sx={{ flex: 1, minWidth: 0, "@container (max-width: 760px)": { flexBasis: "100%" } }}
          placeholder={shortPrompt ? searchLabel : t(reports ? "audit.reportSearch" : "audit.eventSearch")}
          value={query.q}
          onChange={(e) => change({ q: e.target.value })}
          onKeyDown={(e) => {
            if (e.key === "Escape") change({ q: "" });
          }}
          slotProps={{
            htmlInput: { maxLength: 180, "aria-label": searchLabel, title: t("audit.searchHint") },
            input: {
              startAdornment: (
                <InputAdornment position="start">
                  <SearchRounded fontSize="small" />
                </InputAdornment>
              ),
              endAdornment: query.q && (
                <InputAdornment position="end">
                  <IconButton size="small" edge="end" aria-label={t("audit.clear")} onClick={() => change({ q: "" })}>
                    <Close fontSize="small" />
                  </IconButton>
                </InputAdornment>
              ),
            },
          }}
        />
        <TypeFilter {...{ reports, query, change, labels }} />
        <DateFilter query={query} change={change} />
        <Tooltip title={t("audit.filters")}>
          <Button
            variant="outlined"
            color={active.length ? "primary" : "inherit"}
            aria-label={t("audit.filters")}
            aria-haspopup="dialog"
            onClick={() => setDraft(query)}
            sx={{
              gap: 0.8,
              borderColor: "divider",
              px: 1.75,
              "@container (max-width: 500px)": { minWidth: 40, px: 1 },
            }}
          >
            <Badge
              color="primary"
              badgeContent={active.length}
              sx={{ "& .MuiBadge-badge": { minWidth: 16, height: 16, px: 0.5, fontSize: 10 } }}
            >
              <TuneRounded fontSize="small" />
            </Badge>
            <Box component="span" sx={{ "@container (max-width: 500px)": { display: "none" } }}>
              {t("audit.filters")}
            </Box>
          </Button>
        </Tooltip>
      </Stack>
      {(query.action || query.kind || query.start || query.end || active.length > 0) && (
        <Stack
          direction="row"
          flexWrap="wrap"
          alignItems="center"
          useFlexGap
          gap={0.75}
          sx={{
            mt: 1,
            "@container (max-width: 520px)": {
              flexWrap: "nowrap",
              overflowX: "auto",
              scrollbarWidth: "thin",
              "& .MuiChip-root": { flexShrink: 0, maxWidth: "92%" },
            },
          }}
        >
          {query.action && (
            <Chip
              size="small"
              label={labels.get(query.action) ?? query.action}
              onDelete={() => change({ action: "" })}
            />
          )}
          {query.kind && <Chip size="small" label={t("audit." + query.kind)} onDelete={() => change({ kind: "" })} />}
          {(query.start || query.end) && (
            <Chip
              size="small"
              label={query.start === query.end ? query.start : (query.start || "…") + " – " + (query.end || "…")}
              onDelete={() => change({ start: "", end: "" })}
            />
          )}
          {active.map((key) => (
            <Chip
              key={key}
              size="small"
              title={query[key]}
              label={names[key] + " · " + (key === "actor" && query.actor === "0" ? t("audit.guest") : query[key])}
              onDelete={() => change({ [key]: "" })}
              sx={{ maxWidth: "100%" }}
            />
          ))}
        </Stack>
      )}
      <Dialog
        open={!!draft}
        fullWidth
        maxWidth="xs"
        onClose={() => setDraft(undefined)}
        aria-labelledby="audit-filter-title"
        PaperProps={{
          component: "form",
          sx: { mx: { xs: 1.5, sm: 4 }, width: "calc(100% - 24px)" },
          onSubmit: (e: React.FormEvent) => {
            e.preventDefault();
            apply();
          },
        }}
      >
        <DialogTitle id="audit-filter-title">{t("audit.filters")}</DialogTitle>
        <DialogContent>
          <Stack gap={2.25} sx={{ pt: 1 }}>
            {fields.map((key) => {
              const numeric = key === "actor" || key === "target" || key === "resolved_by" || key === "code";
              return (
                <TextField
                  key={key}
                  label={names[key]}
                  size="small"
                  value={draft?.[key] ?? ""}
                  onChange={(e) => draft && setDraft({ ...draft, [key]: e.target.value })}
                  helperText={key === "actor" ? t("audit.guestHint") : undefined}
                  slotProps={{
                    htmlInput: numeric
                      ? {
                          inputMode: "numeric",
                          pattern: key === "actor" || key === "code" ? "[0-9]+" : "[1-9][0-9]*",
                          maxLength: 15,
                        }
                      : { maxLength: key === "ip" ? 64 : key === "reason" ? 80 : 128 },
                  }}
                />
              );
            })}
          </Stack>
        </DialogContent>
        <DialogActions sx={{ px: { xs: 2, sm: 3 }, pb: 2, flexWrap: "wrap" }}>
          <Button
            sx={{ mr: "auto" }}
            onClick={() => {
              change(Object.fromEntries(fields.map((key) => [key, ""])));
              setDraft(undefined);
            }}
          >
            {t("user.reset")}
          </Button>
          <Button onClick={() => setDraft(undefined)}>{t("common:cancel")}</Button>
          <Button variant="contained" type="submit">
            {t("user.apply")}
          </Button>
        </DialogActions>
      </Dialog>
    </Box>
  );
}
