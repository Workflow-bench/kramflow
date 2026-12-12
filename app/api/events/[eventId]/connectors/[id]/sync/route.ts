import { NextResponse } from "next/server";
import { requireCapability } from "@/lib/server/capabilities";
import { supabaseAdmin } from "@/lib/supabase/server";
import { resolveTarget, TARGET_MESSAGE } from "@/lib/server/connector-bindings";
import { loadConnector, runConnector } from "@/lib/server/connectors";
import { syncHealth, type ApplyReport } from "@/lib/integrations/sync";

export const maxDuration = 90;
const NO_STORE = { "Cache-Control": "no-store" };
// POST {fullResync?, revision} : the manual copy (KF-303). It reads the source and COMMITS the copy under a database lease (see runConnector); only `committed:true` means the copy was saved. A paused or archived connection is refused,
// and pausing, archiving or changing the setup while a run is in flight does not cancel it: its source request may finish, but its result is not stored. HTTP 200 is only ever a committed complete copy.
export async function POST(request: Request, { params }: { params: Promise<{ eventId: string; id: string }> }) {
  const { eventId, id } = await params;
  const auth = await requireCapability(eventId, "integrations.manage");
  if (auth instanceof NextResponse) return auth;
  const b = (await request.json().catch(() => ({}))) as { fullResync?: unknown; revision?: unknown; rebuild?: unknown };
  const db = supabaseAdmin();
  const c = await loadConnector(db, auth.eventId, id);
  if (!c.ok) return c.disabled ? NextResponse.json({ ok: false, code: "disabled", error: "Connections aren't enabled on this database yet." }, { status: 501, headers: NO_STORE }) : NextResponse.json({ ok: false, error: "Couldn't read the connection." }, { status: 503, headers: NO_STORE });
  if (!c.row) return NextResponse.json({ ok: false, code: "connector_not_found", error: "That connection isn't available." }, { status: 404, headers: NO_STORE });
  if (c.row.archived) return NextResponse.json({ ok: false, code: "archived", error: "It is archived. Restore it first." }, { status: 409, headers: NO_STORE });
  if (!c.row.enabled) return NextResponse.json({ ok: false, code: "off", error: "It is paused. Turn it on first." }, { status: 409, headers: NO_STORE });
  if (Number.isInteger(b.revision) && b.revision !== c.row.revision) return NextResponse.json({ ok: false, code: "connector_stale", error: "This connection changed since you opened it. Nothing was copied." }, { status: 409, headers: NO_STORE });
  const t = await resolveTarget(db, auth.eventId, c.row.setup);
  if (!t.ok) return NextResponse.json({ ok: false, code: t.code, error: TARGET_MESSAGE[t.code] }, { status: t.disabled ? 501 : t.code === "destinations_unavailable" ? 503 : 409, headers: NO_STORE });
  const out = await runConnector(db, auth.eventId, { id: c.row.id, revision: c.row.revision, config: t.config }, { fullResync: b.fullResync === true, acceptRebuild: b.rebuild === true });
  const rep = (r: { report: ApplyReport }) => ({ created: r.report.created.length, updated: r.report.updated.length, duplicates: r.report.duplicates.length, ignoredStale: r.report.ignoredStale.length, deletedAtSource: r.report.deletedAtSource.length, invalid: r.report.invalid.length });
  if (out.kind === "refused") {
    const map = { busy: [409, "run_in_progress", "Another copy of this connection is running. Wait for it, then check the health line. Nothing was changed."], stale: [409, "connector_stale", "This connection changed while the copy was starting. Nothing was copied."], off: [409, "off", "It is paused. Turn it on first."], archived: [409, "archived", "It is archived. Restore it first."], not_found: [404, "connector_not_found", "That connection isn't available."], rebuild_required: [409, "rebuild_required", "The saved copy came from a different source or mapping. Copying now would build a new copy from scratch and keep the earlier one as earlier. Nothing was copied; confirm the rebuild to go ahead."] } as const;
    const [status, code, error] = map[out.status];
    return NextResponse.json({ ok: false, committed: false, code, error }, { status, headers: NO_STORE });
  }
  if (out.kind === "corrupt") return NextResponse.json({ ok: false, committed: false, code: "state_corrupt", error: "The stored copy of this connection could not be read, so nothing was fetched or replaced. The stored data is untouched; an administrator needs to repair it." }, { status: 409, headers: NO_STORE });
  if (out.kind === "commit_failed") return NextResponse.json({ ok: false, committed: null, code: "commit_unknown", error: "The source was read, but the database did not confirm saving the copy, so it is not known whether it was saved. The previous copy is kept. Check the last-copied time, then try again.", fetched: rep(out.res) }, { status: 503, headers: NO_STORE });
  if (out.kind === "not_committed") {
    const why: Record<string, string> = { lost: "another copy took over", expired: "this copy ran past its time", stale_version: "the stored copy changed meanwhile", stale_config: "the connection's setup changed meanwhile", paused: "the connection was paused meanwhile", archived: "the connection was archived meanwhile", no_state: "the stored copy is missing", not_found: "the connection is gone", superseded: "another copy took over" };
    return NextResponse.json({ ok: false, committed: false, code: "not_committed", error: `The source was read, but the copy was NOT saved because ${why[out.why] ?? "the connection changed"}. The previous copy is kept.`, fetched: rep(out.res) }, { status: 409, headers: NO_STORE });
  }
  const complete = out.res.outcome === "complete";
  const kind = (m: string) => (m === "full" ? "full check" : "copy");
  const note = out.res.rebuilt ? "The setup changed, so a new copy was built from scratch. The earlier copy is kept and labelled as earlier." : out.res.resumed && out.res.requestedMode !== out.res.scanMode ? `An unfinished ${kind(out.res.scanMode)} was continued first, exactly as it began (you asked for a ${kind(out.res.requestedMode)}).` : out.res.resumed ? `Continued the unfinished ${kind(out.res.scanMode)}.` : null;
  const scanInfo = { scanMode: out.res.scanMode, requestedMode: out.res.requestedMode, resumed: out.res.resumed, rebuilt: out.res.rebuilt, note };
  return NextResponse.json({ ok: complete, committed: true, saved: true, outcome: out.res.outcome, ...scanInfo, version: out.version, pages: out.res.pages, report: rep(out.res), health: syncHealth(out.res.state, Date.now()), ...(complete ? {} : { error: out.res.state.lastError ?? "The copy did not finish. What was copied so far is saved; the next run continues." }) }, { status: complete ? 200 : 422, headers: NO_STORE }); // a committed failure is a definite answer (422), not an unknown outcome (5xx)
}
