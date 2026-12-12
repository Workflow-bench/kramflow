import { NextResponse } from "next/server";
import { requireEventAccess } from "@/lib/server/require-event-access";
import { supabaseAdmin } from "@/lib/supabase/server";
import { eventFormConfigFor } from "@/lib/validation/form-config";
import { legacySelectKeys } from "@/lib/domain/form-contract";
import { BASELINE_HEADER, decodeBaseline, hasDetailKeys, parseDetailsPatch, parseDetailsRow, sameWire, type DetailsWire } from "@/lib/domain/event-details";
import { METADATA_BASELINE_HEADER, decodeMetadataBaseline, sameMetadataValue } from "@/lib/domain/defaults-contract";
import { missingFunction, notEnabled } from "@/lib/server/db-errors";
import { UUID } from "@/lib/domain/event-danger";
import { validateMetadata } from "@/lib/domain/event-settings";
import { describeDiff, diffDefinitions, isChanged, nextVersion } from "@/lib/domain/form-definition";
import { appendHistory } from "@/lib/server/object-history";
import { getUserDisplayName } from "@/lib/server/user-display-name";

export async function GET(_request: Request, { params }: { params: Promise<{ eventId: string }> }) {
  const { eventId } = await params;
  const auth = await requireEventAccess(eventId, "viewer");
  if (auth instanceof NextResponse) return auth;

  const { data, error } = await supabaseAdmin().from("events").select("*").eq("id", eventId).single();
  if (error || !data) return NextResponse.json({ ok: false, error: "Event not found" }, { status: 404 });
  return NextResponse.json({ ok: true, event: data });
}

// Event settings (name/date/venue/timezone/form_config) and delete both
// stay owner-only — a step above "editor," which grants cue-sheet content
// access but not event-level configuration or destructive control.
export async function PATCH(request: Request, { params }: { params: Promise<{ eventId: string }> }) {
  const { eventId } = await params;
  const auth = await requireEventAccess(eventId, "owner");
  if (auth instanceof NextResponse) return auth;

  let body: { name?: unknown; form_config?: unknown; event_date?: unknown; venue?: unknown; timezone?: unknown; time_format?: unknown; metadata?: unknown; expected_form?: unknown } = {};
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ ok: false, error: "Invalid request." }, { status: 400 });
  }
  if (!body || typeof body !== "object" || Array.isArray(body)) return NextResponse.json({ ok: false, error: "Invalid request." }, { status: 400 });

  const patch: Record<string, unknown> = {};
  let formDiff: string | null = null;
  // lib/validation/form-config.ts exists specifically to validate this
  // shape but was never actually wired up — a malformed field (bad
  // group/type enum) previously saved unchecked and only broke silently
  // on read, when components/forms/program-form.tsx's shallow
  // Array.isArray check let it through but the field itself failed to
  // render for every collaborator on the event.
  // R1 F4: a form_config change (save OR reset) must say which definition it was made from: expected_form = { custom: false } (the standard fields) or { custom: true, revision } where revision
  // is the definitionRevision the client read (null for a definition saved before revisions existed). The write is ONE conditional UPDATE on that baseline, so a stale tab changes nothing:
  // no overwrite, no version, no history. (The compare-and-set is a single SQL statement; whether the real database serialises two of them is NOT proved here: tests use a model.)
  let baseline: { custom: false } | { custom: true; revision: string | null } | null = null;
  if (body.form_config !== undefined) {
    const x = body.expected_form as { custom?: unknown; revision?: unknown } | null | undefined;
    if (x && x.custom === false) baseline = { custom: false };
    else if (x && x.custom === true && (x.revision === null || typeof x.revision === "string")) baseline = { custom: true, revision: x.revision as string | null };
    else return NextResponse.json({ ok: false, error: "Say which version of the fields this change was made from (expected_form). Nothing was saved." }, { status: 400 });
    const cur = await supabaseAdmin().from("events").select("form_config").eq("id", eventId).maybeSingle();
    if (cur.error || !cur.data) return NextResponse.json({ ok: false, error: "Couldn't read the current fields. Nothing was saved." }, { status: 503 });
    const old = (cur.data as { form_config?: { fields?: never[]; definitionVersion?: number; definitionRevision?: string } | null }).form_config ?? null;
    const matches = old === null ? !baseline.custom : baseline.custom && (old.definitionRevision ?? null) === baseline.revision;
    if (!matches) return NextResponse.json({ ok: false, code: "form_conflict", error: "The form fields were changed somewhere else since you opened them. Nothing was saved." }, { status: 409 });
    if (body.form_config !== null) {
      // A reference key an earlier definition kept as a plain choice list stays that way unchanged (not silently rewritten); every other key, type, option, reference and rule is held to the contract.
      const parsed = eventFormConfigFor(legacySelectKeys(old)).safeParse(body.form_config);
      if (!parsed.success) {
        return NextResponse.json({ ok: false, error: "Invalid form_config", errors: parsed.error.flatten() }, { status: 400 });
      }
      // KF-024: the server numbers the definition. A client cannot choose or skip a version; an unchanged definition keeps its number.
      const diff = diffDefinitions(old?.fields ?? null, parsed.data.fields);
      patch.form_config = { ...parsed.data, definitionVersion: nextVersion(old?.definitionVersion, diff, !!old), definitionRevision: crypto.randomUUID() };
      if (isChanged(diff)) formDiff = describeDiff(diff);
    } else {
      patch.form_config = null;
      if (old) formDiff = "__reset__";
    }
  }
  // Event Details (name, start date, venue, time zone, 12/24h): every key that is present must be valid (nothing is silently dropped, cut or cleared), absent means unchanged, null clears an optional one.
  // The write must also say which values it was made from (the baseline header) and is ONE conditional UPDATE on them, so two owners saving from different baselines cannot overwrite each other.
  const detailsRequested = hasDetailKeys(body as Record<string, unknown>);
  let detailsBaseline: DetailsWire | null = null;
  let metaBaseline: { raw: Record<string, unknown> | null } | null = null;
  if (detailsRequested) {
    const parsed = parseDetailsPatch(body as Record<string, unknown>);
    if (!parsed.ok) return NextResponse.json({ ok: false, error: "Check the event details. Nothing was saved.", errors: parsed.errors }, { status: 400 });
    Object.assign(patch, parsed.patch);
    detailsBaseline = decodeBaseline(request.headers.get(BASELINE_HEADER));
    if (!detailsBaseline) return NextResponse.json({ ok: false, code: "baseline_required", error: "Say which event details this change was made from. Nothing was saved." }, { status: 400 });
  }
  // KF-026: optional details after essential setup (client reference, labels, brand colour, location detail, notes). Validated, bounded, plain text.
  if (body.metadata !== undefined) {
    const m = validateMetadata(body.metadata);
    if (!m.ok) return NextResponse.json({ ok: false, error: "Check the details.", errors: m.errors }, { status: 400 });
    patch.metadata = m.value;
    // Settings 02: the optional details are replaced as one object, so the write must say which object it was made from (as it was read) and is one conditional UPDATE on it.
    const mb = decodeMetadataBaseline(request.headers.get(METADATA_BASELINE_HEADER));
    if (!mb.ok) return NextResponse.json({ ok: false, code: "baseline_required", error: "Say which optional details this change was made from. Nothing was saved." }, { status: 400 });
    metaBaseline = mb;
  }
  if (Object.keys(patch).length === 0) {
    return NextResponse.json({ ok: false, error: "Nothing to update." }, { status: 400 });
  }

  let write = supabaseAdmin().from("events").update(patch).eq("id", eventId);
  if (baseline) write = !baseline.custom ? write.is("form_config", null) : baseline.revision === null ? write.not("form_config", "is", null).is("form_config->>definitionRevision", null) : write.eq("form_config->>definitionRevision", baseline.revision);
  if (detailsBaseline) {
    const b = detailsBaseline;
    write = write.eq("name", b.name);
    write = b.event_date === null ? write.is("event_date", null) : write.eq("event_date", b.event_date);
    write = b.venue === null ? write.is("venue", null) : write.eq("venue", b.venue);
    write = b.timezone === null ? write.is("timezone", null) : write.eq("timezone", b.timezone);
    if (b.time_format) write = write.eq("time_format", b.time_format);
  }
  if (metaBaseline) write = metaBaseline.raw === null ? write.is("metadata", null) : write.filter("metadata", "eq", JSON.stringify(metaBaseline.raw));
  // With a baseline the UPDATE may match nothing (zero rows = the baseline moved); without one the update is by id as before.
  const conditional = !!baseline || !!detailsBaseline || !!metaBaseline;
  const res = conditional ? await write.select("*") : await write.select("*").single();
  const error = res.error;
  const data = Array.isArray(res.data) ? (res.data[0] ?? null) : res.data;
  if (!error && !data) {
    // Zero rows: with a baseline that means it moved between the client's read and this write (or the event is gone); otherwise the event is gone. Either way nothing was written.
    if (detailsBaseline || metaBaseline) {
      const now = await supabaseAdmin().from("events").select("*").eq("id", eventId).maybeSingle();
      if (now.error) return NextResponse.json({ ok: false, error: "Couldn't confirm the current details. Nothing was saved." }, { status: 503 });
      if (!now.data) return NextResponse.json({ ok: false, error: "Event not found" }, { status: 404 });
      const current = parseDetailsRow(now.data, eventId);
      const detailsMoved = !!detailsBaseline && !!current && !sameWire(current, detailsBaseline);
      const metaMoved = !!metaBaseline && !sameMetadataValue((now.data as { metadata?: unknown }).metadata ?? null, metaBaseline.raw);
      const code = metaMoved && !detailsMoved ? "metadata_conflict" : detailsBaseline && !metaMoved ? "details_conflict" : metaBaseline && !detailsBaseline ? "metadata_conflict" : "details_conflict";
      return NextResponse.json({ ok: false, code, error: code === "metadata_conflict" ? "The optional details were changed somewhere else since you opened them. Nothing was saved." : "The event details were changed somewhere else since you opened them. Nothing was saved.", current: current ?? undefined, currentMetadata: (now.data as { metadata?: unknown }).metadata ?? null }, { status: 409 });
    }
    return baseline
      ? NextResponse.json({ ok: false, code: "form_conflict", error: "The form fields were changed somewhere else since you opened them. Nothing was saved." }, { status: 409 })
      : NextResponse.json({ ok: false, error: "Event not found" }, { status: 404 });
  }
  if (error) {
    // time_format is added by the prepared migration; before it is applied the choice cannot be stored.
    if (("time_format" in patch || detailsBaseline?.time_format) && notEnabled(error)) return NextResponse.json({ ok: false, code: "disabled", error: "The 12/24-hour setting isn't enabled on this database yet." }, { status: 501 });
    if ("metadata" in patch && notEnabled(error)) return NextResponse.json({ ok: false, code: "disabled", error: "Event details aren't enabled on this database yet. Nothing was saved." }, { status: 501 });
    console.error(error);
    return NextResponse.json({ ok: false, error: "Something went wrong. Try again." }, { status: 500 });
  }
  if (formDiff) {
    const db = supabaseAdmin();
    // A reset is recorded too (a summary line, not a snapshot): the definition is gone, so its version numbers start again from 1 on the next custom save.
    const summary = formDiff === "__reset__" ? "Cue form fields reset to the standard fields (the next custom definition starts again at version 1)" : `Cue form fields changed (version ${(patch.form_config as { definitionVersion: number }).definitionVersion}): ${formDiff}`;
    await appendHistory(db, { eventId, kind: "show", objectId: eventId, action: "form-definition", actorId: auth.userId, actorName: await getUserDisplayName(db, auth.userId), summary });
  }
  if ("metadata" in patch) {
    const db = supabaseAdmin();
    await appendHistory(db, { eventId, kind: "show", objectId: eventId, action: "event-details", actorId: auth.userId, actorName: await getUserDisplayName(db, auth.userId), summary: "Updated the optional event details" });
  }
  return NextResponse.json({ ok: true, event: data });
}

// Settings 12. Deletion is ONE database call that locks the event and re-checks, inside the same transaction as the
// delete, the CURRENT owner, the typed name, the baseline the confirmation was made from and that nothing is live or
// armed (supabase/migrations/20261209090000_event_delete_transfer_safety.sql). The check above it is a courtesy only.
// The cascade removes the dependent rows. Success is answered only when this request removed the row. No replay safety
// is claimed: a repeat answers "not found".
export async function DELETE(request: Request, { params }: { params: Promise<{ eventId: string }> }) {
  const { eventId } = await params;
  const auth = await requireEventAccess(eventId, "owner");
  if (auth instanceof NextResponse) return auth;
  const refuse = (status: number, code: string, error: string, extra: Record<string, unknown> = {}) => NextResponse.json({ ok: false, code, error, ...extra }, { status });

  let body: Record<string, unknown> | null = null;
  try {
    const raw: unknown = await request.json();
    if (raw && typeof raw === "object" && !Array.isArray(raw)) body = raw as Record<string, unknown>;
  } catch { /* handled below */ }
  const { eventId: named, confirmName, baseline, operationId } = body ?? {};
  if (typeof confirmName !== "string" || typeof baseline !== "string" || typeof operationId !== "string" || !UUID.test(operationId)) {
    return refuse(400, "confirmation_required", "Review the event and confirm it by name before deleting. Nothing was deleted.");
  }
  if (named !== eventId) return refuse(400, "wrong_event", "This confirmation was made for a different event. Nothing was deleted.");

  const { data, error } = await supabaseAdmin().rpc("delete_event_checked", { p_event_id: eventId, p_actor: auth.userId, p_name: confirmName, p_baseline: baseline });
  if (error) {
    if (missingFunction(error) || notEnabled(error)) return refuse(501, "disabled", "Deleting events isn't switched on for this database yet. Nothing was deleted.");
    // The transaction was aborted by the database (lock not available, deadlock, serialisation): nothing was changed.
    if (["55P03", "40P01", "40001"].includes(error.code ?? "")) return refuse(409, "busy", "The event was being changed at the same moment. Nothing was deleted. Review it again.");
    console.error(error);
    return NextResponse.json({ ok: false, error: "Something went wrong. It is not confirmed whether the event was deleted." }, { status: 500 });
  }
  const r = (data ?? {}) as { status?: string; blockers?: unknown };
  switch (r.status) {
    case "deleted": return NextResponse.json({ ok: true, deleted: true, eventId, operationId });
    case "not_found": return refuse(404, "not_found", "Event not found. This request deleted nothing.");
    case "not_owner": return refuse(403, "not_owner", "You are no longer the owner of this event. Nothing was deleted.");
    case "name_mismatch": return refuse(400, "confirm", "Type the event's name exactly to confirm. Nothing was deleted.");
    case "changed": return refuse(409, "changed", "The event changed since you reviewed it. Nothing was deleted. Review it again.");
    case "unsafe": return refuse(409, "unsafe", "Something is still live or armed. Nothing was deleted.", { blockers: Array.isArray(r.blockers) ? r.blockers : [] });
    default: return NextResponse.json({ ok: false, error: "Something went wrong. It is not confirmed whether the event was deleted." }, { status: 500 });
  }
}
