import { NextResponse } from "next/server";
import { requireEventAccess } from "@/lib/server/require-event-access";
import { supabaseAdmin } from "@/lib/supabase/server";
import { loadReadiness } from "@/lib/server/readiness-store";
import { ownershipOf } from "@/lib/domain/ownership";
import { safeHttpUrl } from "@/lib/domain/defaults-contract";

// GET : which system owns each kind of data in this event, and how old the local snapshots are (KF-025). Read only; no contacts.
// Settings 02: a group that cannot be READ (the readiness store is not enabled on this database) is reported as unavailable, never as an empty list. Facts that need no store
// (who owns the plan, that no prices are held) stay available and are labelled on their own. Source links are exposed only when they are explicit http(s) URLs.
const READ_FROM_STORE = new Set(["people", "inventory", "media"]);
export async function GET(_req: Request, { params }: { params: Promise<{ eventId: string }> }) {
  const auth = await requireEventAccess((await params).eventId, "viewer");
  if (auth instanceof NextResponse) return auth;
  const rd = await loadReadiness(supabaseAdmin(), auth.eventId);
  if (rd.enabled && !rd.ok) return NextResponse.json({ ok: false, error: "Couldn't read the records. This is not 'all local'." }, { status: 503 });
  const groups = ownershipOf(rd.enabled && rd.ok ? rd.data.requirements : [], Date.now()).map((g) => {
    if (!rd.enabled && READ_FROM_STORE.has(g.group)) return { group: g.group, label: g.label, local: 0, external: [], available: false, sentence: "Not enabled on this database yet, so these records can't be listed. That is not the same as having none." };
    return { ...g, available: true, external: g.external.map((c) => ({ system: c.system, records: c.records, stale: c.stale, neverRead: c.neverRead, example: safeHttpUrl(c.example) })) };
  });
  return NextResponse.json({ ok: true, readiness: rd.enabled, groups });
}
