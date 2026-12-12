import { NextResponse } from "next/server";
import { requireEventAccess } from "@/lib/server/require-event-access";
import { supabaseAdmin } from "@/lib/supabase/server";
import { listIssues, getIssue } from "@/lib/server/plan-issues";
import { recordAck, recordsForEvent, recordsForUser } from "@/lib/server/acknowledgements";
import { ackStatus, ackWording, ackWordingAbout, type AckStatus } from "@/lib/plan/acknowledgement";
import { describeCueChange, diffSnapshots, type PlanDiff } from "@/lib/plan/diff";
import { getUserDisplayName } from "@/lib/server/user-display-name";

// Inventory KF-120/KF-121. What the signed-in member has done with the latest issued version, and (for editors and
// owners) where every member stands. Reading this IS the "delivered" fact for the latest version: the server shows it to
// that person, and records only that, never that they looked at it or agreed.
const NO_STORE = { "Cache-Control": "no-store" };

export async function GET(_request: Request, { params }: { params: Promise<{ eventId: string }> }) {
  const { eventId } = await params;
  const auth = await requireEventAccess(eventId, "viewer");
  if (auth instanceof NextResponse) return auth;
  const supabase = supabaseAdmin();
  const issues = await listIssues(supabase, auth.eventId);
  if (!issues.ok) {
    return NextResponse.json({ ok: false, code: issues.reason, error: issues.message }, { status: issues.reason === "disabled" ? 501 : 500, headers: NO_STORE });
  }
  const latest = issues.value[0] ?? null;
  const versionOf = new Map(issues.value.map((i) => [i.id, i.versionNumber]));
  if (latest) await recordAck(supabase, { eventId: auth.eventId, issueId: latest.id, userId: auth.userId, state: "delivered" });

  // The diff from the version someone last acknowledged to the latest one, built once per version and reused.
  const cache = new Map<string, PlanDiff | null>();
  let latestSnap: Awaited<ReturnType<typeof getIssue>> | null = null;
  const diffSince = async (issueId: string): Promise<PlanDiff | null> => {
    if (cache.has(issueId)) return cache.get(issueId)!;
    latestSnap ??= latest ? await getIssue(supabase, auth.eventId, latest.id) : null;
    const old = await getIssue(supabase, auth.eventId, issueId);
    const d = latestSnap && latestSnap.ok && old.ok ? diffSnapshots(old.value.snapshot, latestSnap.value.snapshot) : null;
    cache.set(issueId, d);
    return d;
  };
  // ackStatus is synchronous, so the (few) diffs it may ask for are resolved first.
  const prefetch = async (records: { issueId: string; versionNumber: number; state: string }[]) => {
    const acked = records.filter((r) => r.state === "acknowledged" && latest && r.versionNumber < latest.versionNumber);
    for (const r of acked) await diffSince(r.issueId);
  };
  const statusFor = async (records: Awaited<ReturnType<typeof recordsForUser>> extends infer R ? (R extends { ok: true; value: infer V } ? V : never) : never): Promise<AckStatus> => {
    await prefetch(records);
    return ackStatus(records, latest ? { issueId: latest.id, versionNumber: latest.versionNumber } : null, (id) => cache.get(id) ?? null);
  };

  const mine = await recordsForUser(supabase, auth.eventId, auth.userId, versionOf);
  if (!mine.enabled) return NextResponse.json({ ok: false, code: "disabled", error: "Acknowledgements aren't enabled on this database yet." }, { status: 501, headers: NO_STORE });
  if (!mine.ok) return NextResponse.json({ ok: false, error: mine.message }, { status: 500, headers: NO_STORE });
  const myStatus = await statusFor(mine.value);
  let context: { from: number; to: number; changes: string[]; consequential: number } | null = null;
  if (myStatus.kind === "reack-needed") {
    const ackedIssue = [...mine.value].filter((r) => r.state === "acknowledged" && r.versionNumber === myStatus.ackedVersion)[0];
    const d = ackedIssue ? cache.get(ackedIssue.issueId) ?? null : null;
    context = { from: myStatus.ackedVersion, to: myStatus.version, consequential: d?.summary.consequential ?? 0, changes: (d?.cues ?? []).filter((c) => c.consequential).slice(0, 12).map(describeCueChange) };
  }

  let recipients: { userId: string; name: string; role: string; status: AckStatus; wording: string }[] | undefined;
  if (auth.role !== "viewer") {
    const all = await recordsForEvent(supabase, auth.eventId, versionOf);
    const people: { userId: string; role: string }[] = [];
    const { data: ev } = await supabase.from("events").select("owner_id").eq("id", auth.eventId).maybeSingle();
    if (ev?.owner_id) people.push({ userId: ev.owner_id as string, role: "owner" });
    const { data: collabs } = await supabase.from("event_collaborators").select("user_id, role, status").eq("event_id", auth.eventId);
    for (const c of (collabs as { user_id: string | null; role: string; status: string }[] | null) ?? []) if (c.user_id && c.status === "accepted") people.push({ userId: c.user_id, role: c.role });
    recipients = [];
    for (const p of people) {
      const records = all.enabled && all.ok ? (all.value.get(p.userId) ?? []) : [];
      const status = await statusFor(records);
      recipients.push({ userId: p.userId, name: await getUserDisplayName(supabase, p.userId), role: p.role, status, wording: ackWordingAbout(status) });
    }
  }

  return NextResponse.json({ ok: true, latest, mine: { status: myStatus, wording: ackWording(myStatus), context }, ...(recipients ? { recipients } : {}) }, { headers: NO_STORE });
}
