import { NextResponse } from "next/server";
import { requireCapability } from "@/lib/server/capabilities";
import { supabaseAdmin } from "@/lib/supabase/server";
import { logActivityAs } from "@/lib/server/activity-log";
import { AUDIT_MAX_ROWS, auditCsv, auditJson, type AuditRow } from "@/lib/server/audit-export";

// Inventory KF-290: export the event's audit trail (owner: audit.export). Redacted, bounded, formula-safe, and the export
// itself is recorded. Read-only with respect to everything else.
export async function GET(request: Request, { params }: { params: Promise<{ eventId: string }> }) {
  const { eventId } = await params;
  const auth = await requireCapability(eventId, "audit.export");
  if (auth instanceof NextResponse) return auth;
  const url = new URL(request.url);
  const format = url.searchParams.get("format") ?? "json";
  if (format !== "json" && format !== "csv") return NextResponse.json({ ok: false, error: "format must be json or csv." }, { status: 400 });
  const iso = (v: string | null) => (v && !Number.isNaN(Date.parse(v)) ? new Date(v).toISOString() : null);
  const from = iso(url.searchParams.get("from"));
  const to = iso(url.searchParams.get("to"));
  if ((url.searchParams.get("from") && !from) || (url.searchParams.get("to") && !to)) return NextResponse.json({ ok: false, error: "from and to must be dates." }, { status: 400 });

  const supabase = supabaseAdmin();
  let q = supabase.from("activity_log").select("created_at, action, detail, actor_name, actor_user_id").eq("event_id", auth.eventId).order("created_at", { ascending: false }).limit(AUDIT_MAX_ROWS + 1);
  if (from) q = q.gte("created_at", from);
  if (to) q = q.lte("created_at", to);
  const { data, error } = await q;
  if (error) return NextResponse.json({ ok: false, error: "Something went wrong. Try again." }, { status: 500 });
  const all = (data ?? []) as AuditRow[];
  const truncated = all.length > AUDIT_MAX_ROWS;
  const rows = truncated ? all.slice(0, AUDIT_MAX_ROWS) : all;
  await logActivityAs(supabase, auth.eventId, auth.userId, "auditExport", `Exported ${rows.length} audit entries as ${format.toUpperCase()}${from || to ? ` (${from ?? "start"} to ${to ?? "now"})` : ""}`);
  const headers = { "Cache-Control": "no-store", "X-Kramflow-Export-Rows": String(rows.length), "X-Kramflow-Export-Truncated": String(truncated) };
  if (format === "csv") return new NextResponse(auditCsv(rows), { headers: { ...headers, "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": 'attachment; filename="audit.csv"' } });
  return NextResponse.json(auditJson(rows, { eventId: auth.eventId, from, to, generatedAt: new Date().toISOString(), truncated }), { headers });
}
