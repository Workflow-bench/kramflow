import { NextResponse } from "next/server";
import { requireEventAccess } from "@/lib/server/require-event-access";
import { grantsFor, loadScopedGrantsChecked } from "@/lib/server/capabilities";
import { supabaseAdmin } from "@/lib/supabase/server";
import { can, type Grant, type RolePreset } from "@/lib/domain/capabilities";

// GET : what each person can do in this event, and why (KF-293). READ-ONLY explanation over the same grants the server enforces; it grants nothing and changes nothing. Everyone
// in the event sees their OWN access. Only people who can manage members also see the roster; invitation tokens and emails of other people never travel in this answer except the
// invited address the owner already sees in Collaborators.
const scopedOf = loadScopedGrantsChecked;
export async function GET(_req: Request, { params }: { params: Promise<{ eventId: string }> }) {
  const headers = { "Cache-Control": "no-store" };
  const auth = await requireEventAccess((await params).eventId, "viewer");
  if (auth instanceof NextResponse) return auth;
  const db = supabaseAdmin();
  const mineScoped = await scopedOf(db, auth.eventId, auth.userId);
  const mine = grantsFor(auth.eventId, auth.role, mineScoped.grants);
  const label = (g: Grant) => (g.scope.kind === "event" ? "this event" : `${g.scope.kind} ${g.scope.id}`);
  const lite = (gs: Grant[]) => gs.map((g) => ({ role: g.role, scope: g.scope, only: g.only ?? null, label: label(g) }));
  const body: { ok: true; mine: ReturnType<typeof lite>; mineReadable: boolean; roster: null | { who: string; status: string; userId: string | null; grantsReadable: boolean; grants: ReturnType<typeof lite> }[]; rosterNote: string | null } = { ok: true, mine: lite(mine), mineReadable: mineScoped.readable, roster: null, rosterNote: null };
  if (can(mine, "members.manage", { kind: "event", id: auth.eventId })) {
    const c = await db.from("event_collaborators").select("user_id, role, invited_email, status").eq("event_id", auth.eventId).order("created_at", { ascending: true });
    if (c.error) { body.rosterNote = "Couldn't read the people in this event, so their access is not shown. That is not the same as none."; }
    else {
      const rows = (c.data ?? []) as { user_id: string | null; role: RolePreset; invited_email: string; status: string }[];
      body.roster = [];
      for (const r of rows) {
        const extra = r.user_id && r.status === "accepted" ? await scopedOf(db, auth.eventId, r.user_id) : { grants: [] as Grant[], readable: true };
        body.roster.push({ who: r.invited_email, status: r.status, userId: r.user_id, grantsReadable: extra.readable, grants: lite([{ role: r.role, scope: { kind: "event", id: auth.eventId } }, ...extra.grants]) });
      }
    }
  }
  return NextResponse.json(body, { headers });
}
