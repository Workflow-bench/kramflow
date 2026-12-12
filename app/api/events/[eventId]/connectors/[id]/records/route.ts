import { NextResponse } from "next/server";
import { requireCapability } from "@/lib/server/capabilities";
import { supabaseAdmin } from "@/lib/supabase/server";
import { copyView, loadConnector, loadStateChecked, sourceIdentity } from "@/lib/server/connectors";
import { loadBinding } from "@/lib/server/connector-bindings";
import { safeData, safeLink } from "@/lib/integrations/view";

const NO_STORE = { "Cache-Control": "no-store" };
const PAGE = 25;
// GET ?offset=&filter=all|missing|removed|archived : a bounded, read-only look at the COPIED records of one connection (a snapshot, not the source) with the skipped-record explanations. Allowlisted fields only, masked and bounded;
// links only when explicit http(s). It changes nothing and contacts nothing.
export async function GET(request: Request, { params }: { params: Promise<{ eventId: string; id: string }> }) {
  const { eventId, id } = await params;
  const auth = await requireCapability(eventId, "integrations.manage");
  if (auth instanceof NextResponse) return auth;
  const db = supabaseAdmin();
  const c = await loadConnector(db, auth.eventId, id);
  if (!c.ok) return NextResponse.json({ ok: false, error: "Couldn't read the connection." }, { status: 503, headers: NO_STORE });
  if (!c.row) return NextResponse.json({ ok: false, code: "connector_not_found", error: "That connection isn't available." }, { status: 404, headers: NO_STORE });
  const st = await loadStateChecked(db, id);
  if (st.kind === "error") return NextResponse.json({ ok: false, error: "Couldn't read the copied records." }, { status: 503, headers: NO_STORE });
  if (st.kind === "corrupt") return NextResponse.json({ ok: false, code: "state_corrupt", error: "The stored copy could not be read. It is left exactly as it is." }, { status: 409, headers: NO_STORE });
  const u = new URL(request.url);
  const offset = Math.max(0, Math.min(1_000_000, Number.parseInt(u.searchParams.get("offset") ?? "0", 10) || 0));
  const filter = u.searchParams.get("filter") ?? "all";
  const state = st.kind === "ok" ? st.state : null;
  // The same copy the connection card describes: during a rebuild, the last confirmed EARLIER copy (the new one is not complete); never a mix of the two.
  const b = await loadBinding(db, auth.eventId, c.row.setup.binding);
  const cv = state ? copyView(state, b.ok ? sourceIdentity({ host: b.dest.host, ...c.row.setup }) : null, st.kind === "ok" ? st.configRevision : null, c.row.revision) : null;
  const all = Object.values(cv?.snapshots ?? {}).sort((a, b) => a.id.localeCompare(b.id));
  const match = (s: (typeof all)[number]) => filter === "missing" ? s.missingAtSource : filter === "removed" ? s.deleted : filter === "archived" ? s.archived : true;
  const rows = all.filter(match);
  const items = rows.slice(offset, offset + PAGE).map((s) => ({ id: s.id, version: s.version, updatedAt: s.updatedAt, deleted: s.deleted, archived: s.archived, missingAtSource: s.missingAtSource, link: safeLink(s.link), ...safeData(s.data) }));
  return NextResponse.json({
    ok: true, connector: { id: c.row.id, label: c.row.label, revision: c.row.revision, archived: c.row.archived },
    provenance: { copiedAt: cv?.copiedAt ?? null, lastAttemptAt: state?.lastAttemptAt ?? null, copyFromEarlierSetup: cv?.earlier ?? false, ...(cv?.rebuilding ? { rebuilding: true } : {}), note: "A copy of the source's records as of the last successful copy. Removed, archived and missing mean different things: removed and archived are what the source said; missing means a complete check did not find it." },
    counts: { total: all.length, removed: all.filter((s) => s.deleted).length, archived: all.filter((s) => s.archived).length, missing: all.filter((s) => s.missingAtSource).length },
    items, total: rows.length, nextOffset: offset + PAGE < rows.length ? offset + PAGE : null,
    skipped: (state?.deadLetters ?? []).slice(-50).map((d) => ({ at: d.at, reason: d.reason, recordId: d.recordId })),
  }, { headers: NO_STORE });
}
