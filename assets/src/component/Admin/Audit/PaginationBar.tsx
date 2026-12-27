import ChevronLeft from "@mui/icons-material/ChevronLeft";
import ChevronRight from "@mui/icons-material/ChevronRight";
import FirstPage from "@mui/icons-material/FirstPage";
import LastPage from "@mui/icons-material/LastPage";
import { Box, IconButton, InputBase, MenuItem, Pagination, Select, Stack, Tooltip, Typography } from "@mui/material";
import React, { useState } from "react";
import { useTranslation } from "react-i18next";
import { AuditPage } from "../../../api/activity";
import { AuditQuery, ChangeQuery, pageSizes } from "./useAudit";

type Props = {
  data?: AuditPage;
  query: AuditQuery;
  change: ChangeQuery;
  loading: boolean;
};

function PageJump({
  page,
  pages,
  change,
  loading,
}: Pick<Props, "change" | "loading"> & { page: number; pages: number }) {
  const { t, i18n } = useTranslation("dashboard");
  const [draft, setDraft] = useState<string>();
  const jump = () => {
    const target = Math.min(pages, Math.max(1, Number(draft) || page));
    setDraft(undefined);
    if (target !== page) change({ page: target });
  };
  const control = (label: string, icon: React.ReactNode, target: number) => (
    <Tooltip title={label}>
      <span>
        <IconButton
          size="small"
          aria-label={label}
          disabled={loading || target === page || target < 1 || target > pages}
          onClick={() => change({ page: target })}
        >
          {icon}
        </IconButton>
      </span>
    </Tooltip>
  );
  return (
    <Stack component="nav" direction="row" alignItems="center" gap={0.25}>
      {control(t("audit.firstPage"), <FirstPage fontSize="small" />, 1)}
      {control(t("audit.previous"), <ChevronLeft fontSize="small" />, page - 1)}
      <InputBase
        disabled={loading}
        value={draft ?? String(page)}
        onChange={(e) => {
          if (/^\d*$/.test(e.target.value)) setDraft(e.target.value);
        }}
        onFocus={(e) => e.target.select()}
        onBlur={jump}
        onKeyDown={(e) => {
          if (e.key === "Escape") setDraft(undefined);
          if (e.key === "Enter") jump();
        }}
        inputProps={{ inputMode: "numeric", "aria-label": t("audit.goToPage"), maxLength: String(pages).length }}
        sx={{
          width: Math.max(40, 16 + String(pages).length * 9),
          borderRadius: "8px",
          border: 1,
          borderColor: "divider",
          typography: "body2",
          "& input": { textAlign: "center", py: 0.6 },
          "&.Mui-focused": { borderColor: "primary.main" },
        }}
      />
      <Typography variant="body2" color="text.secondary" sx={{ mx: 0.5 }}>
        / {pages.toLocaleString(i18n.language)}
      </Typography>
      {control(t("audit.next"), <ChevronRight fontSize="small" />, page + 1)}
      {control(t("audit.lastPage"), <LastPage fontSize="small" />, pages)}
    </Stack>
  );
}

export default function PaginationBar({ data, query, change, loading }: Props) {
  const { t, i18n } = useTranslation("dashboard");
  const total = data?.pagination.total_items ?? 0;
  const page = data?.pagination.page ?? 1;
  const size = query.page_size;
  const pages = Math.max(1, Math.ceil(total / size));
  const first = total ? (page - 1) * size + 1 : 0;
  const format = (n: number) => n.toLocaleString(i18n.language);
  const range = { first: format(first), last: format(Math.min(page * size, total)), total: format(total) };
  return (
    <Stack
      direction="row"
      alignItems="center"
      justifyContent="space-between"
      flexWrap="wrap"
      useFlexGap
      gap={1}
      sx={{
        px: 2,
        py: 1.2,
        borderTop: 1,
        borderColor: "divider",
        fontVariantNumeric: "tabular-nums",
        "& .compact": { display: "none" },
        "@container (max-width: 680px)": {
          px: 1.25,
          py: 1,
          "& nav": { order: 1, width: "100%", justifyContent: "center" },
          "& ul": { justifyContent: "center" },
          "& .MuiPaginationItem-root": { minWidth: 29, mx: 0.2 },
        },
        "@container (max-width: 405px)": {
          "& .compact": { display: "inline", fontSize: 13 },
          "& .full": { display: "none" },
        },
      }}
    >
      <Typography variant="body2" color="text.secondary" role="status">
        <span className="full">{t("audit.range", range)}</span>
        <span className="compact">
          {range.first}–{range.last} / {range.total}
        </span>
      </Typography>
      {pages > 5 ? (
        <PageJump {...{ page, pages, change, loading }} />
      ) : (
        <Pagination
          shape="rounded"
          page={page}
          count={pages}
          disabled={loading || !total}
          onChange={(_, page) => change({ page })}
          getItemAriaLabel={(type, n) => (type === "page" ? t("audit.page", { n }) : t("audit." + type))}
        />
      )}
      <Select
        size="small"
        value={size}
        onChange={(e) => change({ page_size: Number(e.target.value) })}
        sx={{
          typography: "body2",
          borderRadius: "8px",
          "& .MuiSelect-select": { py: 0.75, pl: 1.25 },
          "& fieldset": { borderColor: "divider" },
        }}
        inputProps={{ "aria-label": t("common:rowsPerPage") }}
        renderValue={(num) => (
          <Box title={t("settings.perPage", { num })}>
            <span className="full">{t("settings.perPage", { num })}</span>
            <span className="compact">{num}</span>
          </Box>
        )}
      >
        {pageSizes.map((num) => (
          <MenuItem key={num} value={num}>
            {t("settings.perPage", { num })}
          </MenuItem>
        ))}
      </Select>
    </Stack>
  );
}
