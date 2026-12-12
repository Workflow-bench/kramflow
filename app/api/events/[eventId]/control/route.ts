import { NextResponse } from "next/server";
import { requireCapability } from "@/lib/server/capabilities";
import { supabaseAdmin } from "@/lib/supabase/server";
import { can } from "@/lib/domain/capabilities";
import { currentRunContext } from "@/lib/server/run-log";
import { armIntent, createPairing, disarmNow, readSnapshot, recentReceipts, revokePairing } from "@/lib/server/control-state";
import { armingJson, pairingJson } from "@/lib/server/control-json";
import { appendHistory } from "@/lib/server/object-history";
import { getUserDisplayName } from "@/lib/server/user-display-name";
import { ADAPTER_KINDS, armingStatus, CONTROL_ACTIONS, CONTROL_ADAPTERS_ENABLED, isUuid, MAX_ARM_MINUTES, PAIR_LABEL_MAX, STAGE_TEXT, validateArmRequest, validatePairLabel } from "@/lib/integrations/control";

// External control state (KF-318/319/320, Settings 08). EXTERNAL CONTROL IS OFF: nothing here can send a command to a device or the live handler.
//   GET  (live.control)  the stored intent, the epoch it was read at, the running show, recent command stages and what THIS caller may do. A failed or unreadable part is never "nothing armed".
//   POST {action: arm | disarm}                     (live.control)
//        arm    {attemptId, commands[], minutes, expected:{showId, runId, issueVersion, epoch}}  records an intent for the run, issued version and control epoch the person REVIEWED. A changed or missing run is a 409 stale_run / no_run with no write (the route reads the run first for a prompt answer, but the DATABASE decides: control_arm re-validates the run under locks in the SAME transaction as the write, so a change after this read is refused too); a moved
//               epoch (any Arm or Disarm since) is a 409 stale_epoch with no write; an unreadable run is a 503 and nothing is recorded. Nothing is filtered or coerced.
//        disarm {attemptId}  the emergency kill. Needs NO baseline, NO commands and NO matching run, so it works when a read failed. It disarms whatever is armed and fences any earlier Arm. It cannot undo a command a future adapter had already been authorised to send.
//   POST {action: pair | revoke_pairing}            (integrations.manage)  pair {attemptId, label}; revoke_pairing {id, version}. Pairing preparation records no device, issues no credential and runs no command.
// Every success answers with the canonical stored row (event, attempt, run, version, commands, expiry, epoch). Operation refusals are 400/409/503 with a `code`; 401/403 are access boundaries and 404 is the event-level miss.
const H = { "Cache-Control": "no-store" };
const json = (status: number, body: Record<string, unknown>) => NextResponse.json(body, { status, headers: H });
const off = () => json(501, { ok: false, code: "disabled", error: "This isn't installed on this database yet. Nothing was saved, and external control stays off." });

export async function GET(_req: Request, { params }: { params: Promise<{ eventId: string }> }) {
  const auth = await requireCapability((await params).eventId, "live.control");
  if (auth instanceof NextResponse) return auth;
  const db = supabaseAdmin();
  const [snap, r, ctx] = await Promise.all([readSnapshot(db, auth.eventId), recentReceipts(db, auth.eventId), currentRunContext(db, auth.eventId)]);
  const now = snap.enabled && snap.ok ? snap.value.nowMs : Date.now();
  const state = !snap.enabled ? { enabled: false as const } : !snap.ok ? { enabled: true as const, ok: false as const } : { enabled: true as const, ok: true as const, epoch: snap.value.epoch, arming: snap.value.arming ? armingJson(snap.value.arming) : null, status: armingStatus(snap.value.arming, { runKnown: ctx.ok, runId: ctx.ok ? ctx.runId : null, issueVersion: ctx.ok ? ctx.issueVersion : null, nowMs: now }) };
  const eventScope = { kind: "event" as const, id: auth.eventId };
  return json(200, {
    ok: true, eventId: auth.eventId, controlEnabled: CONTROL_ADAPTERS_ENABLED, adapterKinds: ADAPTER_KINDS, actions: CONTROL_ACTIONS, maxMinutes: MAX_ARM_MINUTES, pairLabelMax: PAIR_LABEL_MAX,
    run: ctx.ok && ctx.runId && ctx.showId && ctx.issueVersion !== null ? { showId: ctx.showId, runId: ctx.runId, issueVersion: ctx.issueVersion } : null, runReadable: ctx.ok, state,
    receipts: r.enabled && r.ok ? r.value.map((x) => ({ ...x, words: STAGE_TEXT[x.stage] })) : r.enabled ? null : [], now,
    capabilities: { arm: true, disarm: true, managePairing: can(auth.grants, "integrations.manage", eventScope, []) },
  });
}

/** The DATABASE clock for judging a pairing's state in an answer (never this server's own clock); falls back to this server's only when the snapshot can't be read. */
async function dbNow(db: ReturnType<typeof supabaseAdmin>, eventId: string): Promise<number> {
  const snap = await readSnapshot(db, eventId);
  return snap.enabled && snap.ok ? snap.value.nowMs : Date.now();
}

export async function POST(request: Request, { params }: { params: Promise<{ eventId: string }> }) {
  const { eventId } = await params;
  const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
  const action = body?.action;
  if (action !== "arm" && action !== "disarm" && action !== "pair" && action !== "revoke_pairing") return json(400, { ok: false, code: "invalid", error: "Choose arm, disarm, pair or revoke_pairing." });
  const auth = await requireCapability(eventId, action === "pair" || action === "revoke_pairing" ? "integrations.manage" : "live.control");
  if (auth instanceof NextResponse) return auth;
  const db = supabaseAdmin();
  const name = () => getUserDisplayName(db, auth.userId);

  if (action === "disarm") {
    if (!isUuid(body?.attemptId)) return json(400, { ok: false, code: "invalid", error: "The request needs a stable attempt id." });
    const r = await disarmNow(db, { eventId: auth.eventId, userId: auth.userId, attemptId: body!.attemptId as string });
    if (!r.enabled) return off();
    if (!r.ok) return json(503, { ok: false, code: "unconfirmed", error: "The disarm wasn't confirmed. Treat device control as possibly still armed, use the Run screen's own controls, and check again." });
    if (r.value.kind === "ok") await appendHistory(db, { eventId: auth.eventId, kind: "show", objectId: auth.eventId, action: "control.disarm", actorId: auth.userId, actorName: await name(), summary: `Disarmed external control (kill switch); ${r.value.disarmedIds.length} intent${r.value.disarmedIds.length === 1 ? "" : "s"} ended` });
    return json(200, { ok: true, armed: false, replay: r.value.kind === "replay", eventId: auth.eventId, attemptId: r.value.attemptId, epoch: r.value.epoch, disarmedIds: r.value.disarmedIds, note: "Disarmed. This ends the recorded intent. It cannot undo a command that was already authorised and sent." });
  }

  if (action === "arm") {
    const v = validateArmRequest(body);
    if (!v.ok) return json(400, { ok: false, code: "invalid", error: v.error, errors: { [v.field]: v.error } });
    const ctx = await currentRunContext(db, auth.eventId);
    if (!ctx.ok) return json(503, { ok: false, code: "run_unreadable", error: "Couldn't read which show is running, so nothing was recorded. That is not the same as the run having changed." });
    if (!ctx.runId || !ctx.showId || ctx.issueVersion === null) return json(409, { ok: false, code: "no_run", error: "No show is running from an issued version, so there is nothing to record an intent for. Nothing was recorded.", current: { run: null } });
    const e = v.value.expected;
    if (ctx.showId !== e.showId || ctx.runId !== e.runId || ctx.issueVersion !== e.issueVersion) return json(409, { ok: false, code: "stale_run", error: "The running show or its issued version is not the one you reviewed. Nothing was recorded. Read the current state and decide again.", current: { run: { showId: ctx.showId, runId: ctx.runId, issueVersion: ctx.issueVersion } } });
    const r = await armIntent(db, { eventId: auth.eventId, userId: auth.userId, attemptId: v.value.attemptId, showId: e.showId, runId: e.runId, issueVersion: e.issueVersion, commands: v.value.commands, minutes: v.value.minutes, expectedEpoch: e.epoch });
    if (!r.enabled) return off();
    if (!r.ok) return json(503, { ok: false, code: "unconfirmed", error: "The database didn't confirm the intent. It is not known whether it was recorded." });
    const x = r.value;
    if (x.kind === "stale") return json(409, { ok: false, code: "stale_epoch", error: "Device control was armed or disarmed since you reviewed it. Nothing was recorded. Read the current state and decide again.", current: { epoch: x.epoch } });
    if (x.kind === "stale_run") return json(409, { ok: false, code: "stale_run", error: "The running show or its issued version is not the one you reviewed. Nothing was recorded. Read the current state and decide again.", current: { run: x.current && x.current.showId && x.current.runId && x.current.issueVersion !== null ? { showId: x.current.showId, runId: x.current.runId, issueVersion: x.current.issueVersion } : null } });
    if (x.kind === "no_run") return json(409, { ok: false, code: "no_run", error: "No show is running from an issued version, so there is nothing to record an intent for. Nothing was recorded.", current: { run: null } });
    if (x.kind === "run_unavailable") return json(503, { ok: false, code: "run_unreadable", error: "The database can't check which show is running here, so nothing was recorded. That is not the same as the run having changed." });
    if (x.kind === "conflict") return json(409, { ok: false, code: "attempt_conflict", error: "That request id was already used for something different. Nothing was changed." });
    if (x.kind === "invalid") return json(400, { ok: false, code: "invalid", error: "The request was not valid. Nothing was recorded." });
    if (x.kind === "ok") await appendHistory(db, { eventId: auth.eventId, kind: "show", objectId: auth.eventId, action: "control.arm", actorId: auth.userId, actorName: await name(), summary: `Recorded an intent for ${x.arming.commands.join(", ")} for show ${x.arming.showId ?? "?"}, run ${x.arming.runId.slice(0, 8)}, issued version ${x.arming.issueVersion}, until ${new Date(x.arming.expiresAtMs).toISOString()}${x.replaced.length ? ` (replaced ${x.replaced.length} earlier intent${x.replaced.length === 1 ? "" : "s"})` : ""}. External control is still off.` });
    return json(x.kind === "ok" ? 201 : 200, { ok: true, armed: true, replay: x.kind === "replay", arming: armingJson(x.arming), epoch: x.epoch, replacedIds: x.replaced, note: "Recorded. External control is off, so nothing can send these commands yet." });
  }

  if (action === "pair") {
    if (!isUuid(body?.attemptId)) return json(400, { ok: false, code: "invalid", error: "The request needs a stable attempt id. Nothing was saved." });
    const label = validatePairLabel(body?.label);
    if (!label.ok) return json(400, { ok: false, code: "invalid_label", error: label.error, errors: { label: label.error } });
    const r = await createPairing(db, { eventId: auth.eventId, userId: auth.userId, attemptId: body!.attemptId as string, label: label.value });
    if (!r.enabled) return off();
    if (!r.ok) return json(503, { ok: false, code: "unconfirmed", error: "The database didn't confirm the pairing code. It is not known whether one was made, and it can't be used by anything yet." });
    const x = r.value;
    if (x.kind === "conflict") return json(409, { ok: false, code: "attempt_conflict", error: "That request id was already used for something different. Nothing was changed." });
    if (x.kind === "limit") return json(409, { ok: false, code: "limit", error: "Ten pairing codes are already waiting. Revoke one you don't need first." });
    if (x.kind === "invalid_label") return json(400, { ok: false, code: "invalid_label", error: "Use 1 to 60 characters with no control characters.", errors: { label: "Use 1 to 60 characters." } });
    if (x.kind === "invalid") return json(400, { ok: false, code: "invalid", error: "The request was not valid. Nothing was saved." });
    if (x.kind === "replay") return json(200, { ok: true, replay: true, secretAvailable: false, pairing: pairingJson(x.pairing, await dbNow(db, auth.eventId)), message: "This request already made the code. It was shown once and cannot be shown again. Revoke it and make a new one if you did not save it." });
    await appendHistory(db, { eventId: auth.eventId, kind: "show", objectId: auth.eventId, action: "control.pair", actorId: auth.userId, actorName: await name(), summary: `Made a pairing code for “${x.pairing.label}” (${x.pairing.id.slice(0, 8)}). Nothing is paired and no device was contacted.` });
    return json(201, { ok: true, replay: false, secretAvailable: true, pairing: pairingJson(x.pairing, x.pairing.createdAtMs), code: x.code, expiresAtMs: x.pairing.expiresAtMs, note: "Shown once. It works once and expires. No local adapter exists yet, so nothing can use it." });
  }

  // revoke_pairing
  const version = body?.version;
  if (!isUuid(body?.id) || typeof version !== "number" || !Number.isInteger(version) || version < 1) return json(400, { ok: false, code: "invalid", error: "Say which pairing code and version you reviewed. Nothing was revoked." });
  const r = await revokePairing(db, { eventId: auth.eventId, userId: auth.userId, id: body!.id as string, version });
  if (!r.enabled) return off();
  if (!r.ok) return json(503, { ok: false, code: "unconfirmed", error: "The database didn't confirm the revoke. It is not known whether the code was revoked." });
  const x = r.value; const now = await dbNow(db, auth.eventId);
  if (x.kind === "not_found") return json(404, { ok: false, code: "pairing_not_found", error: "That pairing code isn't available." });
  if (x.kind === "ok") { await appendHistory(db, { eventId: auth.eventId, kind: "show", objectId: auth.eventId, action: "control.pair.revoke", actorId: auth.userId, actorName: await name(), summary: `Revoked pairing code “${x.pairing.label}” (${x.pairing.id.slice(0, 8)})` }); return json(200, { ok: true, pairing: pairingJson(x.pairing, now) }); }
  if (x.kind === "already_revoked" && x.pairing) return json(200, { ok: true, alreadyRevoked: true, pairing: pairingJson(x.pairing, now) });
  const why = { used: ["used", "That code was already used, so it can't be revoked."], expired: ["expired", "That code has already expired."], stale: ["pairing_stale", "That code changed since you opened it. Read the list again."], already_revoked: ["revoked", "That code is already revoked."] } as const;
  const w = why[x.kind as keyof typeof why];
  return json(409, { ok: false, code: w[0], error: w[1], ...(x.pairing ? { current: pairingJson(x.pairing, now) } : {}) });
}
