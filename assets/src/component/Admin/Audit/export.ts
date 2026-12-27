import { AuditPage, AuditRecord } from "../../../api/activity";

function csvCell(value: unknown) {
  const text = String(value ?? "");
  // Names, reports and user agents can contain spreadsheet formulas.
  const safe = /^[\s\u0000-\u001f]*[=+@-]/.test(text) ? "'" + text : text;
  return '"' + safe.replace(/"/g, '""') + '"';
}

function row(record: AuditRecord) {
  const common = {
    id: record.id,
    created_at: record.created_at,
    actor_id: record.actor ?? 0,
    actor_name: record.actor_user?.nickname,
    target_id: record.target,
    target_name: "kind" in record && record.target_user ? record.target_user.nickname : record.file?.name,
  };
  return "kind" in record
    ? {
        ...common,
        kind: record.kind,
        target_hash: record.target_hash,
        reason: record.reason,
        detail: record.detail,
        resolved: !!record.resolved,
        resolved_by: record.resolved_by,
        resolver_name: record.resolver?.nickname,
        resolved_at: record.resolved_at,
      }
    : {
        ...common,
        file_hash: record.file?.id,
        action: record.action,
        status: record.status ?? 0,
        ip: record.ip,
        user_agent: record.agent,
        correlation_id: record.correlation_id,
      };
}

export function exportPage(page: AuditPage) {
  if (!page.items.length) return;
  const rows = page.items.map(row);
  const csv = [
    Object.keys(rows[0]).join(","),
    ...rows.map((entry) => Object.values(entry).map(csvCell).join(",")),
  ].join("\r\n");
  const url = URL.createObjectURL(new Blob(["\uFEFF", csv], { type: "text/csv;charset=utf-8" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = ("kind" in page.items[0] ? "abuse-reports" : "audit-log") + "-page-" + page.pagination.page + ".csv";
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
