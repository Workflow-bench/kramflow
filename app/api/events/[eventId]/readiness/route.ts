import { NextResponse } from "next/server";
import { parseCommand } from "@/lib/domain/requirements-input";
import { loadContext } from "@/lib/server/readiness-context";
import { runCommand } from "@/lib/server/readiness-commands";
import { loadReadiness } from "@/lib/server/readiness-store";
import { snapshotBody } from "@/lib/server/readiness-snapshot";
import { planBasis } from "@/lib/server/plan-issues";

// Show readiness (Batch 3). GET: everything the readiness screens show, with NO contact details. POST: one command at a time.
// Authorization is by capability at the requirement's own scope; the actor, time, plan version and cue/file versions of every
// statement are decided here. A database without the prepared migration answers { enabled: false }: nothing is "required" or "ready" there.
const NO_STORE = { "Cache-Control": "no-store" };

export async function GET(_request: Request, { params }: { params: Promise<{ eventId: string }> }) {
  const { eventId } = await params;
  const l = await loadContext(eventId, { withName: false });
  if (l instanceof NextResponse) return l;
  const loaded = await loadReadiness(l.client, l.ctx.eventId);
  if (!loaded.enabled) return NextResponse.json({ ok: true, enabled: false, note: "Show readiness isn't installed on this database. Nothing is recorded as required or ready." }, { headers: NO_STORE });
  if (!loaded.ok) return NextResponse.json({ ok: false, error: "Couldn't read show readiness." }, { status: 503, headers: NO_STORE });
  const basis = await planBasis(l.client, l.ctx.eventId, l.sessions);
  const view = basis.status === "unavailable" ? { status: "unavailable" as const } : basis.status === "none" ? { status: "none" as const } : { status: basis.status, versionNumber: basis.latest.versionNumber };
  return NextResponse.json(snapshotBody(loaded.data, l.ctx, l.grants, view), { headers: NO_STORE });
}

export async function POST(request: Request, { params }: { params: Promise<{ eventId: string }> }) {
  const { eventId } = await params;
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ ok: false, error: "That wasn't a valid request." }, { status: 400, headers: NO_STORE });
  }
  const parsed = parseCommand(body);
  if (!parsed.ok) return NextResponse.json({ ok: false, code: "invalid", error: parsed.error }, { status: 400, headers: NO_STORE });
  const l = await loadContext(eventId);
  if (l instanceof NextResponse) return l;
  const out = await runCommand(l.client, l.ctx, parsed.cmd);
  return NextResponse.json(out.body, { status: out.status, headers: NO_STORE });
}
