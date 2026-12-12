import { NextResponse } from "next/server";
import { supabaseAdmin } from "@/lib/supabase/server";
import { loadConnector } from "@/lib/server/connectors";
import { verifySignature } from "@/lib/integrations/signature";
import { loadBinding } from "@/lib/server/connector-bindings";
import { connectorSecrets } from "@/lib/server/connector-keys";

// POST : a signed delivery from the source (KF-304, 305). Verified BEFORE anything is read from the body or stored; the body is only a hint that something changed, the
// canonical record is fetched by the next sync. A repeated delivery id is answered 200 duplicate and not processed again. A bad signature is 401 with no detail.
// Unknown connection or disabled both answer 404, so the route does not confirm which ids exist.
export async function POST(request: Request, { params }: { params: Promise<{ eventId: string; id: string }> }) {
  const { eventId, id } = await params;
  const raw = await request.text();
  if (raw.length > 200_000) return NextResponse.json({ ok: false }, { status: 413 });
  const db = supabaseAdmin();
  const c = await loadConnector(db, eventId, id);
  if (!c.ok || !c.row || !c.row.enabled || c.row.archived) return NextResponse.json({ ok: false }, { status: 404 });
  const bound = await loadBinding(db, eventId, c.row.setup.binding); // the same installed binding the sync uses; none means the delivery is not accepted
  if (!bound.ok) return NextResponse.json({ ok: false }, { status: 404 });
  const secrets = connectorSecrets(bound.dest.secretRef);
  const sig = verifySignature({ header: request.headers.get("x-kramflow-signature"), rawBody: raw, secrets, nowMs: Date.now() });
  if (!sig.ok) return NextResponse.json({ ok: false }, { status: 401 });
  let deliveryId = request.headers.get("x-delivery-id") ?? "";
  if (!deliveryId) { try { deliveryId = String((JSON.parse(raw) as { id?: unknown }).id ?? ""); } catch { /* none */ } }
  if (!deliveryId || deliveryId.length > 200) return NextResponse.json({ ok: false, error: "A delivery needs an id." }, { status: 400 });
  const ins = await db.from("webhook_deliveries").insert({ connector_id: id, delivery_id: deliveryId });
  if (ins.error) {
    if (ins.error.code === "23505") return NextResponse.json({ ok: true, duplicate: true });
    return NextResponse.json({ ok: false }, { status: 503 }); // not recorded, so the source retries; nothing is claimed
  }
  // Receipt only: there is no worker that turns a delivery into a copy. The next manual copy reads the source; nothing is claimed as synchronised.
  return NextResponse.json({ ok: true, duplicate: false, recorded: true, synchronized: false }, { status: 202 });
}
