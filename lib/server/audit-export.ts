import "server-only";
import { neutralizeFormula } from "@/lib/export/cue-export";
import { redact } from "@/lib/server/redact";

// Inventory KF-290: the administrative audit as a file. Rows are redacted (lib/server/redact.ts) before they are
// serialised, CSV cells are neutralised against spreadsheet formulas, and the file says what it covers. The act of
// exporting is itself audited by the route.

export const AUDIT_MAX_ROWS = 5000;

export interface AuditRow {
  created_at: string;
  action: string;
  detail: string | null;
  actor_name: string | null;
  actor_user_id: string | null;
}

const cell = (v: string | null) => {
  const s = neutralizeFormula(redact(v ?? ""));
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

export function auditCsv(rows: AuditRow[]): string {
  const head = "Time (UTC),Action,Detail,Actor,Actor id";
  const lines = rows.map((r) => [r.created_at, r.action, r.detail, r.actor_name, r.actor_user_id].map((c) => cell(c)).join(","));
  return "﻿" + [head, ...lines].join("\r\n") + "\r\n";
}

export function auditJson(rows: AuditRow[], meta: { eventId: string; from: string | null; to: string | null; generatedAt: string; truncated: boolean }) {
  return {
    schema: 1,
    eventId: meta.eventId,
    range: { from: meta.from, to: meta.to },
    generatedAt: meta.generatedAt,
    count: rows.length,
    truncated: meta.truncated,
    note: "Audit entries are redacted: credentials, tokens and key-like values are masked. Retention is not enforced by the application; see the data-handling policy.",
    entries: rows.map((r) => ({ at: r.created_at, action: r.action, detail: redact(r.detail ?? ""), actor: r.actor_name, actorId: r.actor_user_id })),
  };
}
