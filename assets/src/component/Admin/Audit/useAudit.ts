import { createParser, parseAsNumberLiteral, parseAsString, parseAsStringLiteral, useQueryStates } from "nuqs";
import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { shallowEqual } from "react-redux";
import { AuditPage, eventLabels } from "../../../api/activity";
import { defaultOpts, send } from "../../../api/request";
import { useAppDispatch } from "../../../redux/hooks";

export const pageSizes = [10, 25, 50, 100];
const number = createParser({
  parse: (value) => (/^\d+$/.test(value) && Number.isSafeInteger(+value) && +value > 0 ? +value : null),
  serialize: String,
});
const text = parseAsString.withDefault("");
const date = createParser({
  parse: (value) => (/^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(Date.parse(value)) ? value : null),
  serialize: String,
}).withDefault("");

export const emptyFilters = {
  q: "",
  status: "all",
  start: "",
  end: "",
  action: "",
  kind: "",
  actor: "",
  target: "",
  ip: "",
  code: "",
  correlation_id: "",
  reason: "",
  resolved_by: "",
} as const;

function parsers(reports: boolean) {
  const sorts = reports
    ? ["resolved", "id", "created_at", "actor", "kind", "target", "reason", "resolved_at"]
    : ["id", "created_at", "action", "actor", "target", "ip", "status"];
  return {
    page: number.withDefault(1),
    page_size: parseAsNumberLiteral(pageSizes).withDefault(25),
    snapshot: number.withDefault(0),
    order_by: parseAsStringLiteral(sorts).withDefault(sorts[0]),
    order_direction: parseAsStringLiteral(["asc", "desc"]).withDefault(reports ? "asc" : "desc"),
    status: parseAsStringLiteral(reports ? ["all", "pending", "resolved"] : ["all", "success", "failed"]).withDefault(
      "all",
    ),
    q: text,
    start: date,
    end: date,
    action: text,
    kind: parseAsStringLiteral(["", "user", "share"]).withDefault(""),
    actor: text,
    target: text,
    ip: text,
    code: text,
    correlation_id: text,
    reason: text,
    resolved_by: text,
  };
}

export type AuditQuery = ReturnType<typeof useAudit>["query"];
export type ChangeQuery = (patch: Partial<AuditQuery>) => void;

export function useAudit(reports: boolean) {
  const { t } = useTranslation("dashboard");
  const dispatch = useAppDispatch();
  const [query, setQuery] = useQueryStates(parsers(reports));
  const filtered = (Object.keys(emptyFilters) as (keyof typeof emptyFilters)[]).some(
    (field) => query[field] !== emptyFilters[field],
  );
  const [data, setData] = useState<AuditPage>();
  const [failed, setFailed] = useState(false);
  const [loading, setLoading] = useState(true);
  const [generation, reload] = useState(0);
  const lastSearch = useRef(query.q);
  const correctedPage = useRef<typeof query>();
  const labels = useMemo(
    () => new Map(Object.entries(eventLabels).map(([key, label]) => [key, t("settings.event." + label)])),
    [t],
  );

  const change = (patch: Partial<typeof query>) => {
    // Only keep the high-water mark when paging within the same result set.
    setQuery({ page: 1, snapshot: patch.page ? data?.snapshot ?? 0 : 0, ...patch });
  };
  const refresh = () => {
    setQuery({ snapshot: 0 });
    reload((n) => n + 1);
  };

  useEffect(() => {
    // The server already returned the last available page when it corrected the URL's page number.
    const correction = correctedPage.current;
    correctedPage.current = undefined;
    if (correction && shallowEqual(correction, query)) return;

    const controller = new AbortController();
    const { signal } = controller;
    setLoading(true);
    setFailed(false);
    const { start, end, snapshot, q, ...fields } = query;
    const params = new URLSearchParams();
    for (const [field, value] of Object.entries(fields)) {
      if (value !== "") params.set(field, String(value));
    }
    if (snapshot) params.set("snapshot", String(snapshot));
    // Local, inclusive calendar days. Adding a calendar day handles DST boundaries.
    if (start) params.set("from", new Date(start + "T00:00:00").toISOString());
    if (end) {
      const until = new Date(end + "T00:00:00");
      until.setDate(until.getDate() + 1);
      params.set("until", until.toISOString());
    }
    if (q.trim()) {
      params.set("q", q.trim());
      if (!reports) {
        labels.forEach((label, key) => {
          if (label.toLowerCase().includes(q.trim().toLowerCase())) params.append("match_action", key);
        });
      }
    }
    const timer = window.setTimeout(
      async () => {
        try {
          const page = await dispatch(
            send<AuditPage>(
              reports ? "/admin/abuse" : "/admin/activity",
              { params, signal },
              { ...defaultOpts, bypassSnackbar: () => true },
            ),
          );
          if (signal.aborted) return;
          if (!page?.pagination || !page.counts || !Array.isArray(page.items)) throw new Error();
          setData(page);
          // Resolving the last pending item can remove an entire page.
          if (page.pagination.page !== query.page) {
            correctedPage.current = { ...query, page: page.pagination.page };
            setQuery({ page: page.pagination.page });
          }
        } catch {
          if (!signal.aborted) setFailed(true);
        } finally {
          if (!signal.aborted) setLoading(false);
        }
      },
      q && q !== lastSearch.current ? 300 : 0,
    );
    lastSearch.current = q;
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [dispatch, query, reports, labels, generation, setQuery]);

  return { query, data, change, refresh, loading, failed, labels, filtered };
}
