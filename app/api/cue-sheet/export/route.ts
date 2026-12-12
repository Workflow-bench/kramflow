import { NextResponse } from "next/server";
import * as XLSX from "xlsx";
import { buildWorkbook, describeXlsxScope, sessionRows, sheetNames } from "@/lib/export/xlsx-workbook";
import { requireEventAccess } from "@/lib/server/require-event-access";
import { supabaseAdmin } from "@/lib/supabase/server";
import { fetchSessions } from "@/lib/data/sessions";
import { logActivityAs } from "@/lib/server/activity-log";
import { getIssue, planBasis } from "@/lib/server/plan-issues";
import { sessionsFromSnapshot } from "@/lib/plan/snapshot-sessions";
import { provenanceRows, describeExportScope } from "@/lib/export/cue-export";
import { getUserDisplayName } from "@/lib/server/user-display-name";
import { buildExport, EXPORT_PACKS, provenanceHeaders, type ExportPack, type ExportPlanBasis } from "@/lib/export/cue-export";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// Report finding #28 — the cue sheet had no export path at all: an operator
// who wanted a printable/offline copy (for a stage manager without a
// laptop, or a backup before a risky bulk edit) had no way to get one. One
// workbook, one sheet per session, in the same column layout
// lib/parse-cuesheet.ts's resolveColumns() expects — so an exported file
// can be re-imported elsewhere, not just read. Viewer-tier: exporting is a
// read, not a write.

async function exportBasis(supabase: ReturnType<typeof supabaseAdmin>, eventId: string, sessions: Awaited<ReturnType<typeof fetchSessions>>): Promise<ExportPlanBasis> {
  const b = await planBasis(supabase, eventId, sessions);
  if (b.status === "unavailable" || b.status === "none") return { status: b.status };
  return { status: b.status, versionNumber: b.latest.versionNumber, issuedAt: b.latest.issuedAt };
}

export async function GET(request: Request) {
  const params = new URL(request.url).searchParams;
  const eventId = params.get("eventId");
  const auth = await requireEventAccess(eventId, "viewer");
  if (auth instanceof NextResponse) return auth;

  // Inventory KF-086/089/090/092: ?format=xlsx (default, unchanged layout) |
  // json | csv, ?pack=full|av|presenters (json/csv), ?sessionId= to limit to
  // one session. Every format is read-only and role-scoped: a viewer never
  // receives presenter contact details.
  const format = params.get("format") ?? "xlsx";
  if (format !== "xlsx" && format !== "json" && format !== "csv") {
    return NextResponse.json({ ok: false, error: "Unknown export format." }, { status: 400 });
  }
  const pack = (params.get("pack") ?? "full") as ExportPack;
  if (!EXPORT_PACKS.includes(pack)) return NextResponse.json({ ok: false, error: "Unknown export pack." }, { status: 400 });
  if (format === "xlsx" && pack !== "full") {
    return NextResponse.json({ ok: false, error: "Role packs are available as JSON or CSV." }, { status: 400 });
  }
  const sessionId = params.get("sessionId");

  const supabase = supabaseAdmin();

  // The resolved plan, exactly what the cue sheet shows: computed cues carry
  // the times the duration cascade produces, not whatever was last stored.
  let resolved;
  try {
    // A viewer's export is built from rows that never contained the contact (lib/server/data-scope.ts).
    resolved = await fetchSessions(supabase, auth.eventId, { contacts: auth.role === "viewer" ? "omit" : "include" });
  } catch (e) {
    return NextResponse.json({ ok: false, error: e instanceof Error ? e.message : "Couldn't read the cue sheet." }, { status: 500 });
  }
  if (resolved.length === 0) {
    return NextResponse.json({ ok: false, error: "This event has no sessions to export." }, { status: 400 });
  }
  const actorName = await getUserDisplayName(supabase, auth.userId);

  const preview = params.get("preview") === "1";
  const issueId = params.get("issue");
  if (issueId && !UUID.test(issueId)) return NextResponse.json({ ok: false, error: "That issued version doesn't exist." }, { status: 404 });
  if (issueId && format === "xlsx") return NextResponse.json({ ok: false, error: "A file made from an issued version is available as JSON or CSV." }, { status: 400 });

  const { data: eventRow } = await supabase.from("events").select("id, name, venue, timezone, event_date").eq("id", auth.eventId).maybeSingle();
  const event = { id: auth.eventId, name: eventRow?.name ?? "Event", venue: eventRow?.venue ?? null, timezone: eventRow?.timezone ?? null, eventDate: eventRow?.event_date ?? null };

  // The plan the file is made FROM: the current plan, or (KF-085) a chosen issued version, exactly as issued.
  let source = resolved;
  let basis: ExportPlanBasis;
  if (issueId) {
    const got = await getIssue(supabase, auth.eventId, issueId);
    if (!got.ok) return NextResponse.json({ ok: false, error: got.message, code: got.reason }, { status: got.reason === "not-found" ? 404 : got.reason === "disabled" ? 501 : 500 });
    const names = new Map(resolved.map((x) => [x.id, x]));
    const contactByCue = new Map(resolved.flatMap((x) => x.items.map((p) => [p.id, p.presenterContact] as const)));
    source = sessionsFromSnapshot(got.value.snapshot).map((x) => ({
      ...x,
      eventName: names.get(x.id)?.eventName ?? "",
      sheetName: names.get(x.id)?.sheetName ?? x.sheetName,
      // An issued version holds no contacts. Someone who may read contacts gets the CURRENT ones (the file says so); a viewer gets none.
      items: x.items.map((p) => ({ ...p, presenterContact: auth.role === "viewer" ? null : contactByCue.get(p.id) ?? null })),
    }));
    const cur = await planBasis(supabase, auth.eventId, resolved);
    basis = { status: "issue", versionNumber: got.value.summary.versionNumber, issuedAt: got.value.summary.issuedAt, currentStatus: cur.status === "matches" && cur.latest.id === issueId ? "matches" : cur.status === "unavailable" ? "unknown" : "changed", contactsFromCurrent: auth.role !== "viewer" };
  } else {
    basis = await exportBasis(supabase, auth.eventId, resolved);
  }

  if (preview) {
    // What WOULD leave the system, before it does: nothing is downloaded or logged as an export. The same role scope and the same builder as the file.
    const asked = format === "xlsx" ? "full" : pack;
    const built = buildExport({ event, sessions: source, actor: { role: auth.role, name: actorName }, generatedAt: new Date().toISOString(), request: { format: "json", pack: asked, sessionId }, basis });
    if ("error" in built) return NextResponse.json({ ok: false, error: built.error }, { status: 400 });
    const body = JSON.parse(built.body);
    let columns: { key: string; header: string }[];
    let omitted: { key: string; header: string; reason: string }[];
    let privateIncluded: string[];
    let sample: Record<string, unknown>[];
    let xlsxNote: string | null = null;
    if (format === "xlsx") {
      // The Excel preview describes the Excel file: its own template headers, built from the same sessions the file is built from.
      const x = describeXlsxScope(auth.role);
      columns = x.fields; omitted = x.omitted; privateIncluded = x.privateIncluded;
      sample = source.flatMap((sx) => sessionRows(sx, auth.role).cues).slice(0, 3);
      xlsxNote = `The Excel file uses the import template's columns (a title row, then one sheet per session) plus an extra information sheet named "${sheetNames(source).info}" with the details above. It does not carry the JSON-only fields (cue ID, type, status, kicker, team, colour tag). Presenter contacts are blank unless your access covers them.`;
    } else {
      const scope = describeExportScope(asked, auth.role);
      columns = scope.fields; omitted = scope.omitted;
      privateIncluded = scope.fields.filter((f) => f.key === "presenterContact").map((f) => f.header);
      sample = body.sessions[0]?.cues.slice(0, 3) ?? [];
    }
    return NextResponse.json({
      ok: true,
      preview: {
        format,
        pack: asked,
        provenance: built.provenance,
        provenanceRows: provenanceRows(built.provenance),
        columns,
        omitted,
        privateIncluded,
        xlsxNote,
        sessions: body.sessions.map((x: { id: string; dayLabel: string; sessionLabel: string; cues: unknown[] }) => ({ id: x.id, label: `${x.dayLabel} ${x.sessionLabel}`.trim(), cues: x.cues.length })),
        sample,
      },
    }, { headers: { "Cache-Control": "no-store" } });
  }

  if (format === "json" || format === "csv") {
    const built = buildExport({
      event,
      sessions: source,
      actor: { role: auth.role, name: actorName },
      generatedAt: new Date().toISOString(),
      request: { format, pack, sessionId },
      basis,
    });
    if ("error" in built) return NextResponse.json({ ok: false, error: built.error }, { status: 400 });
    await logActivityAs(
      supabase,
      auth.eventId,
      auth.userId,
      "export",
      `Exported ${built.provenance.counts.cues} cues as ${format.toUpperCase()} (${pack} pack, ${built.provenance.scope.partial ? "partial" : "whole event"}${issueId ? `, from issued version ${built.provenance.plan.issuedVersion}` : ""})`
    );
    return new NextResponse(built.body, {
      headers: {
        "Content-Type": built.contentType,
        "Content-Disposition": `attachment; filename="${built.filename}"`,
        "Cache-Control": "no-store",
        ...provenanceHeaders(built.provenance),
      },
    });
  }

  // The workbook is made from the same resolved, role-scoped sessions the preview describes (contacts are read through the caller's scope, so they
  // are present whether they are stored on the cue row or in the restricted table, and absent for a viewer).
  const generated = new Date().toISOString();
  const info = buildExport({ event, sessions: source, actor: { role: auth.role, name: actorName }, generatedAt: generated, request: { format: "json", pack: "full", sessionId: null }, basis });
  const wb = buildWorkbook(source, auth.role, "error" in info ? null : provenanceRows(info.provenance));
  const buffer = XLSX.write(wb, { type: "buffer", bookType: "xlsx" });
  const filename = `cue-sheet-${generated.slice(0, 10)}.xlsx`;
  await logActivityAs(supabase, auth.eventId, auth.userId, "export", `Exported the cue sheet as Excel (${auth.role === "viewer" ? "without presenter contacts" : "full"})`);
  return new NextResponse(buffer, {
    headers: {
      "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      "Content-Disposition": `attachment; filename="${filename}"`,
      "Cache-Control": "no-store",
      "X-KramFlow-Export-Generated-At": generated,
      "X-KramFlow-Export-Scope": auth.role === "viewer" ? "full;presenter-contacts-omitted" : "full",
    },
  });
}
