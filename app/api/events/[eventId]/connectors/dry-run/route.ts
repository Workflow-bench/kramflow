import { NextResponse } from "next/server";
import { requireCapability } from "@/lib/server/capabilities";
import { supabaseAdmin } from "@/lib/supabase/server";
import { validateFeedSetup } from "@/lib/integrations/feed-adapter";
import { dryRunConfig, recordSetupTest } from "@/lib/server/connectors";
import { resolveTarget, TARGET_MESSAGE } from "@/lib/server/connector-bindings";
import { safeData, safeLink } from "@/lib/integrations/view";

// POST {config} : validate a setup and read the FIRST page only. It contacts the approved source but saves NO connector and NO imported snapshot (KF-317). A success records, in the database, that THIS setup was
// tested for THIS event (the hash of the setup is computed there); enabling later requires that evidence for the saved setup, so a client flag alone can never enable. The destination host and credential come ONLY from the
// server-installed binding; a caller cannot choose either. No installed binding means refuse before any secret is read or any network is touched (F1). Sample values are allowlisted fields only, masked and bounded.
export async function POST(request: Request, { params }: { params: Promise<{ eventId: string }> }) {
  const auth = await requireCapability((await params).eventId, "integrations.manage");
  if (auth instanceof NextResponse) return auth;
  const b = (await request.json().catch(() => null)) as { config?: unknown } | null;
  const v = validateFeedSetup(b?.config);
  if (!v.ok) return NextResponse.json({ ok: false, error: "Check the setup.", errors: v.errors }, { status: 400 });
  const db = supabaseAdmin();
  const t = await resolveTarget(db, auth.eventId, v.value);
  if (!t.ok) return NextResponse.json({ ok: false, code: t.code, error: TARGET_MESSAGE[t.code] }, { status: t.disabled ? 501 : t.code === "destinations_unavailable" ? 503 : 409 });
  const r = await dryRunConfig(t.config);
  // 422, not 5xx: the source answered or refused, and nothing was saved. The shared lifecycle treats a 5xx as an unknown outcome, which would be wrong for a definite "the source failed".
  if (!r.ok) return NextResponse.json({ ok: false, code: "source_failed", error: r.message, retryable: r.retryable }, { status: 422 });
  const evidence = await recordSetupTest(db, auth.eventId, v.value, auth.userId, r.records, r.hasMore);
  return NextResponse.json({ ok: true, records: r.records, hasMore: r.hasMore, evidenceRecorded: evidence, saved: false, sample: r.sample.map((s) => ({ id: s.id, version: s.version, updatedAt: s.updatedAt, link: safeLink(s.link), ...safeData(s.data) })) }, { status: 200 });
}
