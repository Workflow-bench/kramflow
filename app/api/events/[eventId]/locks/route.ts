import { NextResponse } from "next/server";
import { requireEventAccess } from "@/lib/server/require-event-access";
import { supabaseAdmin } from "@/lib/supabase/server";
import { getUserDisplayName } from "@/lib/server/user-display-name";
import { logActivityAs } from "@/lib/server/activity-log";
import { acquireLock, listLocks, releaseLock } from "@/lib/server/row-locks";
import { lockView } from "@/lib/domain/row-locks";

// KF-066. GET: the active locks (any member may see them). POST {programId, reason, minutes}: take or extend your own lock (editors). DELETE {programId, force?}:
// release yours; the event owner may deliberately unlock someone else's with force:true, which is recorded. A lock never touches the live show.
const NO_STORE = { "Cache-Control": "no-store" };
const json = (b: unknown, status = 200) => NextResponse.json(b, { status, headers: NO_STORE });

export async function GET(_r: Request, { params }: { params: Promise<{ eventId: string }> }) {
  const { eventId } = await params;
  const auth = await requireEventAccess(eventId, "viewer");
  if (auth instanceof NextResponse) return auth;
  const now = Date.now();
  const r = await listLocks(supabaseAdmin(), auth.eventId, now);
  if (!r.enabled) return json({ ok: true, enabled: false, locks: [] });
  if (!r.ok) return json({ ok: false, error: "Couldn't read the locks." }, 503);
  return json({ ok: true, enabled: true, serverNow: now, locks: r.locks.map((l) => lockView(l, auth.userId, now)) });
}

async function body(request: Request): Promise<Record<string, unknown> | null> {
  try {
    const b = await request.json();
    return b && typeof b === "object" ? (b as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

export async function POST(request: Request, { params }: { params: Promise<{ eventId: string }> }) {
  const { eventId } = await params;
  const auth = await requireEventAccess(eventId, "editor");
  if (auth instanceof NextResponse) return auth;
  const b = await body(request);
  if (!b || typeof b.programId !== "string") return json({ ok: false, error: "Say which cue." }, 400);
  const client = supabaseAdmin();
  const name = await getUserDisplayName(client, auth.userId);
  const r = await acquireLock(client, { eventId: auth.eventId, programId: b.programId, userId: auth.userId, userName: name, reason: b.reason, minutes: b.minutes });
  switch (r.kind) {
    case "acquired": return json({ ok: true, lock: lockView(r.lock, auth.userId, Date.now()) });
    case "held": return json({ ok: false, code: "held", error: `${r.lock.ownerName} already holds this lock (${r.lock.reason}).`, lock: lockView(r.lock, auth.userId, Date.now()) }, 423);
    case "invalid": return json({ ok: false, error: r.error }, 400);
    case "unknown_cue": return json({ ok: false, error: "That cue isn't part of this event." }, 404);
    case "too_many": return json({ ok: false, code: "too_many", error: "You hold the most locks allowed. Release some first." }, 409);
    case "disabled": return json({ ok: false, code: "disabled", error: "Row locks aren't enabled on this database yet. Nothing was locked." }, 501);
    default: return json({ ok: false, error: "Something went wrong. Try again." }, 500);
  }
}

export async function DELETE(request: Request, { params }: { params: Promise<{ eventId: string }> }) {
  const { eventId } = await params;
  const auth = await requireEventAccess(eventId, "editor");
  if (auth instanceof NextResponse) return auth;
  const b = await body(request);
  if (!b || typeof b.programId !== "string") return json({ ok: false, error: "Say which cue." }, 400);
  const client = supabaseAdmin();
  const r = await releaseLock(client, { eventId: auth.eventId, programId: b.programId, userId: auth.userId, isEventOwner: auth.role === "owner", force: b.force === true });
  switch (r.kind) {
    case "released":
      if (r.by === "owner") await logActivityAs(client, auth.eventId, auth.userId, "lockForceRelease", "Unlocked a cue held by someone else");
      return json({ ok: true, by: r.by });
    case "not_locked": return json({ ok: true, by: "none" });
    case "forbidden": return json({ ok: false, code: "forbidden", error: `${r.lock.ownerName} holds this lock. Only the event owner can unlock it, deliberately.` }, 403);
    case "disabled": return json({ ok: false, code: "disabled", error: "Row locks aren't enabled on this database yet." }, 501);
    default: return json({ ok: false, error: "Something went wrong. Try again." }, 500);
  }
}
