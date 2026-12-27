import DownloadOutlined from "@mui/icons-material/DownloadOutlined";
import RefreshRounded from "@mui/icons-material/RefreshRounded";
import SearchOffRounded from "@mui/icons-material/SearchOffRounded";
import TaskAltRounded from "@mui/icons-material/TaskAltRounded";
import { Alert, Box, Button, Container, Stack, Tooltip, Typography } from "@mui/material";
import React, { useState } from "react";
import { useTranslation } from "react-i18next";
import { AuditRecord } from "../../../api/activity";
import PageTitle from "../../../router/PageTitle";
import PageContainer from "../../Pages/PageContainer";
import AuditTable from "./AuditTable";
import { Filters, StatusTabs } from "./Filters";
import PaginationBar from "./PaginationBar";
import RecordDetails from "./RecordDetails";
import { exportPage } from "./export";
import { useAudit } from "./useAudit";

export function Events() {
  return <AuditViewer reports={false} />;
}

export function Reports() {
  return <AuditViewer reports />;
}

function AuditViewer({ reports }: { reports: boolean }) {
  const { t } = useTranslation("dashboard");
  const { query, data, change, loading, failed, refresh, labels, filtered } = useAudit(reports);
  const [selected, select] = useState<AuditRecord>();
  const index = selected && data ? data.items.indexOf(selected) : -1;
  const title = t(reports ? "nav.abuseReport" : "nav.events");
  const notice = failed ? (
    <Alert severity="error" action={<Button onClick={refresh}>{t("audit.retry")}</Button>}>
      {t("audit.loadError")}
    </Alert>
  ) : !loading && !data?.items.length ? (
    <Stack role="status" alignItems="center" gap={1} py={4} color="text.secondary">
      {reports && !filtered ? <TaskAltRounded sx={{ fontSize: 38 }} /> : <SearchOffRounded sx={{ fontSize: 38 }} />}
      <Typography fontWeight={500} color="text.primary">
        {t("audit.empty")}
      </Typography>
      <Typography variant="body2" textAlign="center">
        {t(filtered ? "audit.noMatches" : reports ? "audit.noReports" : "audit.noEvents")}
      </Typography>
    </Stack>
  ) : undefined;
  return (
    <PageContainer>
      <PageTitle title={title} />
      <Container
        maxWidth="xl"
        sx={{
          height: { xs: "calc(100dvh - 88px)", sm: "100%" },
          my: { xs: -2, sm: 0 },
          containerType: "inline-size",
          display: "flex",
          flexDirection: "column",
          minHeight: 430,
        }}
      >
        <Stack
          direction="row"
          alignItems="center"
          gap={1}
          mb={1.5}
          sx={{
            "& .MuiButton-root": { borderRadius: "8px", height: 36, gap: 0.75 },
            "@container (max-width: 500px)": {
              "& .MuiButton-root": { px: 1, minWidth: 36 },
              "& .buttonText": { display: "none" },
            },
          }}
        >
          <Typography
            variant="h4"
            component="h1"
            fontWeight={600}
            flex={1}
            sx={{
              minWidth: 0,
              hyphens: "auto",
              overflowWrap: "anywhere",
              "@container (max-width: 600px)": { fontSize: 24 },
            }}
          >
            {title}
          </Typography>
          <Tooltip title={t("node.refresh")}>
            <span>
              <Button
                aria-label={t("node.refresh")}
                disabled={loading}
                onClick={refresh}
                variant="outlined"
                color="inherit"
                sx={{ borderColor: "divider" }}
              >
                <RefreshRounded fontSize="small" />
                <span className="buttonText">{t("node.refresh")}</span>
              </Button>
            </span>
          </Tooltip>
          <Tooltip title={t("audit.exportHint")}>
            <span>
              <Button
                onClick={() => data && exportPage(data)}
                disabled={loading || failed || !data?.items.length}
                aria-label={t("audit.exportHint")}
                variant="contained"
              >
                <DownloadOutlined fontSize="small" />
                <span className="buttonText">{t("audit.export")}</span>
              </Button>
            </span>
          </Tooltip>
        </Stack>
        <StatusTabs {...{ reports, query, change, filtered }} counts={failed ? undefined : data?.counts} />
        <Filters {...{ reports, query, change, labels }} />
        <Box
          sx={{
            display: "flex",
            flexDirection: "column",
            flex: 1,
            minHeight: 255,
            border: 1,
            borderColor: "divider",
            borderRadius: 1,
            overflow: "hidden",
          }}
        >
          <AuditTable {...{ reports, query, change, labels, loading, data, notice, select }} />
          {!failed && <PaginationBar {...{ data, query, change, loading }} />}
        </Box>
        {data && index >= 0 && <RecordDetails items={data.items} {...{ index, select, labels, change, refresh }} />}
      </Container>
    </PageContainer>
  );
}
