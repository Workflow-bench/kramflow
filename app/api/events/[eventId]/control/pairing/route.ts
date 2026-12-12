import { NextResponse } from "next/server";
import { requireCapability } from "@/lib/server/capabilities";
import { supabaseAdmin } from "@/lib/supabase/server";
import { listPairings, readSnapshot } from "@/lib/server/control-state";
import { pairingJson } from "@/lib/server/control-json";

// GET (integrations.manage): pairing PREPARATION metadata: exact label, created and expiry time, state (pending, used, expired, revoked) and a version for conditional revoke. Never a hash, never a code. A separate permission from
// the intent screen on purpose: managing pairing does not need live control, and live control does not grant pairing. Preparation only: nothing is paired, no device was contacted, no credential exists.
const H = { "Cache-Control": "no-store" };
export async function GET(_req: Request, { params }: { params: Promise<{ eventId: string }> }) {
  const auth = await requireCapability((await params).eventId, "integrations.manage");
  if (auth instanceof NextResponse) return auth;
  const db = supabaseAdmin();
  const [list, snap] = await Promise.all([listPairings(db, auth.eventId), readSnapshot(db, auth.eventId)]);
  if (!list.enabled) return NextResponse.json({ ok: false, code: "disabled", error: "Pairing isn't installed on this database yet." }, { status: 501, headers: H });
  if (!list.ok) return NextResponse.json({ ok: false, code: "unavailable", error: "The pairing list couldn't be read." }, { status: 503, headers: H });
  const now = snap.enabled && snap.ok ? snap.value.nowMs : Date.now();
  return NextResponse.json({ ok: true, eventId: auth.eventId, pairings: list.value.map((p) => pairingJson(p, now)), now }, { headers: H });
}
