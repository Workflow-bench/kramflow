// The in-page world for the Device control harness (Settings 08). A small stateful MODEL of the control routes' contracts (the state read with its epoch and capabilities, Arm fenced by the reviewed run/version/epoch with replay, the emergency Disarm,
// pairing preparation with replay and revoke) with a switch for every failure the page must survive. It proves how the REAL Settings page, workspace hook, panel and shared mutation lifecycle behave against those answers; it is NOT the routes or the
// database (route tests over a model, SQL tests, and the isolated-stack scripts cover those). Pairing codes here are synthetic strings. No device, adapter or provider exists and nothing leaves the page.
import "./details-fixture";
export * from "./details-fixture";

/* eslint-disable @typescript-eslint/no-explicit-any */
const w = window as unknown as Record<string, any>;
const cfg = w.__cfg as Record<string, any>;
const J = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const clone = <T,>(x: T): T => JSON.parse(JSON.stringify(x));
// SERVER time, independent of the page's Date (so a skewed or jumping device clock can be modelled): a fixed epoch advanced by the page's monotonic clock.
export const SERVER_EPOCH = Date.UTC(2026, 10, 3, 12);
const serverNow = () => SERVER_EPOCH + performance.now();
const U = (n: number) => `${String(n).padStart(8, "0")}-aaaa-4aaa-8aaa-aaaaaaaaaaaa`;
let uid = 100;
const eventId = () => cfg.eventId ?? "event-1";
const RUN = { showId: "show-main", runId: "run-1234567890abcdef", issueVersion: 3 };
const run: { cur: typeof RUN | null } = { cur: cfg.run === "none" ? null : { ...RUN } };
interface A { id: string; eventId: string; showId: string; runId: string; issueVersion: number; commands: string[]; armedAtMs: number; expiresAtMs: number; disarmedAtMs: number | null; disarmReason: string | null; epoch: number; attemptId: string }
interface P { id: string; eventId: string; label: string; createdAtMs: number; expiresAtMs: number; usedAtMs: number | null; revokedAtMs: number | null; version: number; attemptId: string; code: string }
const m: { epoch: number; armings: A[]; pairings: P[]; disarms: Record<string, { epoch: number; ids: string[] }> } = { epoch: cfg.epoch ?? 0, armings: [], pairings: [], disarms: {} };
if (cfg.armed) m.armings.push({ id: U(1), eventId: eventId(), showId: RUN.showId, runId: RUN.runId, issueVersion: RUN.issueVersion, commands: ["next", "hold"], armedAtMs: serverNow() - 60_000, expiresAtMs: serverNow() + 30 * 60_000, disarmedAtMs: null, disarmReason: null, epoch: ++m.epoch, attemptId: U(2) });
if (cfg.pairings) { m.pairings.push({ id: U(11), eventId: eventId(), label: "OLD DECK ZZZZ_UNBROKEN_" + "X".repeat(28) + "_END", createdAtMs: serverNow() - 120_000, expiresAtMs: serverNow() + 8 * 60_000, usedAtMs: null, revokedAtMs: null, version: 1, attemptId: U(12), code: "111111" }, { id: U(13), eventId: eventId(), label: "Used deck", createdAtMs: serverNow() - 3600_000, expiresAtMs: serverNow() - 3000_000, usedAtMs: serverNow() - 3500_000, revokedAtMs: null, version: 2, attemptId: U(14), code: "222222" }, { id: U(15), eventId: eventId(), label: "Revoked deck", createdAtMs: serverNow() - 3600_000, expiresAtMs: serverNow() - 3000_000, usedAtMs: null, revokedAtMs: serverNow() - 3500_000, version: 2, attemptId: U(16), code: "333333" }); }
const log: { method: string; url: string; body: any }[] = [];
const held: ((r?: Response) => void)[] = [];
const heldGets: ((r: Response) => void)[] = [];
let codeN = 482730;
const caps = () => (cfg.caps ?? "both") as "both" | "live" | "integrations" | "none";
const canLive = () => caps() === "both" || caps() === "live";
const canPair = () => caps() === "both" || caps() === "integrations";
const CAPREFUSE = (c: string) => J(403, { ok: false, code: "capability_required", capability: c, error: "You don't have permission to do that." });
const pub = (a: A) => clone(a);
const status = () => {
  const now = serverNow(); const a = m.armings.at(-1) ?? null;
  if (!a) return { armed: false, why: "Not armed." };
  if (a.disarmedAtMs) return { armed: false, why: "Disarmed." };
  if (a.expiresAtMs <= now) return { armed: false, why: "The arming expired. Arm again." };
  if (cfg.runUnreadable) return { armed: null, why: "The running show couldn't be read, so it isn't known whether this intent still applies." };
  if (!run.cur || run.cur.runId !== a.runId) return { armed: false, why: "The run changed since it was armed. Arm again." };
  if (run.cur.issueVersion !== a.issueVersion) return { armed: false, why: "The issued version changed since it was armed. Arm again." };
  return { armed: true, why: "Armed." };
};
const state = () => {
  if (cfg.get === "missing") return { enabled: false };
  if (cfg.get === "broken") return { enabled: true, ok: false };
  return { enabled: true, ok: true, epoch: m.epoch, arming: m.armings.at(-1) ? pub(m.armings.at(-1)!) : null, status: status() };
};
const view = () => {
  const base: Record<string, any> = { ok: true, eventId: eventId(), controlEnabled: cfg.get === "enabledTrue", maxMinutes: 120, pairLabelMax: 60, run: cfg.runUnreadable ? null : run.cur ? { ...run.cur } : null, runReadable: !cfg.runUnreadable, now: serverNow(), state: state(),
    receipts: cfg.get === "broken" ? null : cfg.receipts ? [{ commandId: "cmd-aaaaaaaa11", stage: "unknown", atMs: serverNow() - 5000, words: "Outcome unknown", detail: "Sent, but nothing answered in time." }] : [], capabilities: { arm: true, disarm: true, managePairing: canPair() } };
  if (cfg.get === "contradictory") base.state = { enabled: true, ok: true, epoch: m.epoch, arming: null, status: { armed: true, why: "Armed." } };
  if (cfg.get === "shape") base.state = { enabled: true, ok: true };
  if (cfg.get === "wrongEvent") base.eventId = "event-2";
  if (cfg.get === "badArming") base.state = { enabled: true, ok: true, epoch: m.epoch, arming: { ...pub(m.armings.at(-1) ?? ({} as A)), commands: [] }, status: { armed: true, why: "Armed." } };
  return base;
};
const sleep = () => new Promise<Response>(() => {});
const mode = (k: string) => cfg[k] as string | undefined;

const inner = window.fetch;
window.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = String(input);
  const path = url.split("?")[0];
  const method = (init?.method ?? "GET").toUpperCase();
  const mm = /^\/api\/events\/(event-[12])\/control(\/pairing)?$/.exec(path);
  if (!mm) return inner(input, init);
  const isPairingGet = !!mm[2];
  const body = init?.body ? JSON.parse(String(init.body)) : null;
  log.push({ method, url, body });
  if (path.includes("/event-2/")) return J(200, { ...view(), eventId: "event-2", state: { enabled: true, ok: true, epoch: 0, arming: null, status: { armed: false, why: "Not armed." } }, run: null, receipts: [] });

  if (method === "GET" && isPairingGet) {
    const pm = mode("pairGet");
    if (pm === "hang") return sleep();
    if (pm === "403") return J(403, { ok: false, error: "Event access refused" });
    if (!canPair() || pm === "capability") return CAPREFUSE("integrations.manage");
    if (pm === "missing") return J(501, { ok: false, code: "disabled", error: "Pairing isn't installed on this database yet." });
    if (pm === "error") return J(503, { ok: false, code: "unavailable" });
    if (pm === "malformed") return J(200, { ok: true, eventId: eventId(), pairings: { bad: true }, now: serverNow() });
    return J(200, { ok: true, eventId: eventId(), now: serverNow(), pairings: m.pairings.slice().reverse().map(({ code: _c, ...p }) => { void _c; return { ...p, state: p.usedAtMs ? "used" : p.revokedAtMs ? "revoked" : p.expiresAtMs <= serverNow() ? "expired" : "pending" }; }) });
  }
  if (method === "GET") {
    const gm = mode("get");
    if (w.__armedGet) { const k = w.__armedGet as string; w.__armedGet = null; return new Promise<Response>((r) => { w.__armedDone = () => r(k === "403" ? J(403, { ok: false }) : k === "404" ? J(404, { ok: false }) : J(200, view())); }); }
    if (!canLive() || gm === "capability") return CAPREFUSE("live.control");
    if (gm === "refused" || gm === "403") return J(403, { ok: false, error: "Access refused" });
    if (gm === "401") return J(401, { ok: false });
    if (gm === "404") return J(404, { ok: false });
    if (gm === "error") return J(503, { ok: false });
    if (gm === "malformed") return new Response("<html>", { status: 200 });
    if (gm === "hang") return sleep();
    if (gm === "hold") return new Promise<Response>((r) => heldGets.push(r));
    return J(200, view());
  }

  const action = body?.action as string;
  if (action === "arm" || action === "disarm") {
    if (!canLive()) return CAPREFUSE("live.control");
  } else if (!canPair()) return CAPREFUSE("integrations.manage");
  const refuse = mode("refuse");
  if (refuse && String(mode("refuseOn") ?? "").split(",").includes(action)) return J(refuse === "401" ? 401 : refuse === "403" ? 403 : 404, { ok: false, error: refuse === "404" ? "Event not found" : "Access withdrawn" });

  if (action === "arm") {
    const am = mode("arm");
    if (am === "hang") return sleep();
    if (am === "refused") return J(409, { ok: false, code: "stale_run", error: "The running show or its issued version is not the one you reviewed. Nothing was recorded." });
    const prior = m.armings.find((a) => a.attemptId === body.attemptId);
    if (prior) return JSON.stringify([...prior.commands].sort()) === JSON.stringify([...body.commands].sort()) && prior.expiresAtMs - prior.armedAtMs === body.minutes * 60_000 ? J(200, { ok: true, armed: true, replay: true, arming: pub(prior), epoch: m.epoch }) : J(409, { ok: false, code: "attempt_conflict", error: "That request id was already used for something different." });
    if (cfg.runUnreadable) return J(503, { ok: false, code: "run_unreadable", error: "Couldn't read which show is running." });
    if (!run.cur) return J(409, { ok: false, code: "no_run", error: "No show is running from an issued version." });
    const e = body.expected;
    if (e.showId !== run.cur.showId || e.runId !== run.cur.runId || e.issueVersion !== run.cur.issueVersion) return J(409, { ok: false, code: "stale_run", error: "stale", current: { run: { ...run.cur } } });
    if (e.epoch !== m.epoch) return J(409, { ok: false, code: "stale_epoch", error: "stale", current: { epoch: m.epoch } });
    for (const a of m.armings) if (!a.disarmedAtMs && a.expiresAtMs > serverNow()) { a.disarmedAtMs = serverNow(); a.disarmReason = "replaced"; }
    const now = serverNow();
    const a: A = { id: U(++uid), eventId: eventId(), showId: e.showId, runId: e.runId, issueVersion: e.issueVersion, commands: [...body.commands].sort(), armedAtMs: now, expiresAtMs: now + body.minutes * 60_000 + (am === "wrong-expiry" ? 60_000 : 0), disarmedAtMs: null, disarmReason: null, epoch: ++m.epoch, attemptId: body.attemptId };
    m.armings.push(a);
    if (am === "lost") throw new TypeError("network lost after commit");
    if (am === "bare") return J(201, { ok: true, armed: true });
    if (am === "no-ended-state") { const { disarmedAtMs: _d, ...row } = pub(a); void _d; return J(201, { ok: true, armed: true, replay: false, arming: row, epoch: m.epoch }); }
    if (am === "wrong-event") return J(201, { ok: true, armed: true, arming: { ...pub(a), eventId: "event-2" }, epoch: m.epoch });
    if (am === "wrong-attempt") return J(201, { ok: true, armed: true, arming: { ...pub(a), attemptId: U(999) }, epoch: m.epoch });
    if (am === "hold") return new Promise<Response>((r) => held.push((alt) => r(alt ?? J(201, { ok: true, armed: true, replay: false, arming: pub(a), epoch: m.epoch }))));
    return J(201, { ok: true, armed: true, replay: false, arming: pub(a), epoch: m.epoch, replacedIds: [], note: "Recorded." });
  }
  if (action === "disarm") {
    const dm = mode("disarm");
    if (dm === "hang") return sleep();
    if (dm === "lostUnapplied") throw new TypeError("network");
    const prior = m.disarms[body.attemptId];
    const ev = () => (dm === "wrong-event" ? "event-2" : dm === "no-event" ? undefined : eventId());
    if (prior) return J(200, { ok: true, armed: false, replay: true, eventId: ev(), attemptId: body.attemptId, epoch: prior.epoch, disarmedIds: prior.ids });
    const ids: string[] = [];
    for (const a of m.armings) if (!a.disarmedAtMs && a.expiresAtMs > serverNow()) { a.disarmedAtMs = serverNow(); a.disarmReason = "disarm"; ids.push(a.id); }
    m.epoch++; m.disarms[body.attemptId] = { epoch: m.epoch, ids };
    if (dm === "lost") throw new TypeError("network");
    if (dm === "bare") return J(200, { ok: true, armed: false });
    if (dm === "wrong-attempt") return J(200, { ok: true, armed: false, eventId: eventId(), attemptId: U(998), epoch: m.epoch, disarmedIds: ids });
    if (dm === "hold") return new Promise<Response>((r) => held.push((alt) => r(alt ?? J(200, { ok: true, armed: false, replay: false, eventId: eventId(), attemptId: body.attemptId, epoch: m.epoch, disarmedIds: ids }))));
    if (dm === "503") return J(503, { ok: false, code: "unconfirmed", error: "The disarm wasn't confirmed." });
    return J(200, { ok: true, armed: false, replay: false, eventId: ev(), attemptId: body.attemptId, epoch: m.epoch, disarmedIds: ids });
  }
  if (action === "pair") {
    const pm = mode("pair");
    if (pm === "hang") return sleep();
    if (pm === "missing") return J(501, { ok: false, code: "disabled", error: "not installed" });
    const prior = m.pairings.find((p) => p.attemptId === body.attemptId);
    const { code: _c, ...rest } = prior ?? ({} as P); void _c;
    const view2 = (p: P) => { const { code: _x, ...r } = p; void _x; return { ...r, state: "pending" }; };
    if (prior) return prior.label === body.label ? J(200, { ok: true, replay: true, secretAvailable: false, pairing: view2(prior), message: "already made" }) : J(409, { ok: false, code: "attempt_conflict", error: "That request id was already used for something different." });
    void rest;
    if (typeof body.label !== "string" || !body.label.trim() || [...body.label.trim()].length > 60) return J(400, { ok: false, code: "invalid_label", error: "Use 1 to 60 characters.", errors: { label: "The server says that name is not allowed." } });
    if (pm === "refuse") return J(400, { ok: false, code: "invalid_label", error: "Use 1 to 60 characters.", errors: { label: "The server says that name is not allowed." } });
    const now = serverNow();
    const p: P = { id: U(++uid), eventId: eventId(), label: body.label.trim(), createdAtMs: now, expiresAtMs: now + 600_000 + (pm === "wrong-expiry" ? 60_000 : 0), usedAtMs: null, revokedAtMs: null, version: 1, attemptId: body.attemptId, code: String(++codeN) };
    m.pairings.push(p);
    if (pm === "lost") throw new TypeError("network lost after commit");
    if (pm === "503") return J(503, { ok: false, code: "unconfirmed", error: "not confirmed" });
    if (pm === "bare") return J(201, { ok: true, code: p.code, expiresAtMs: p.expiresAtMs });
    if (pm === "wrong-name") return J(201, { ok: true, replay: false, secretAvailable: true, pairing: { ...view2(p), label: "Something else" }, code: p.code });
    if (pm === "hold") return new Promise<Response>((r) => held.push((alt) => r(alt ?? J(201, { ok: true, replay: false, secretAvailable: true, pairing: view2(p), code: p.code, expiresAtMs: p.expiresAtMs }))));
    return J(201, { ok: true, replay: false, secretAvailable: true, pairing: view2(p), code: p.code, expiresAtMs: p.expiresAtMs, note: "Shown once." });
  }
  if (action === "revoke_pairing") {
    const p = m.pairings.find((x) => x.id === body.id);
    if (!p) return J(404, { ok: false, code: "pairing_not_found", error: "That pairing code isn't available." });
    const v2 = (q: P) => { const { code: _x, ...r } = q; void _x; return { ...r, state: q.usedAtMs ? "used" : q.revokedAtMs ? "revoked" : q.expiresAtMs <= serverNow() ? "expired" : "pending" }; };
    if (mode("revoke") === "hang") return sleep();
    if (p.usedAtMs) return J(409, { ok: false, code: "used", error: "used", current: v2(p) });
    if (p.revokedAtMs) return J(200, { ok: true, alreadyRevoked: true, pairing: v2(p) });
    if (p.expiresAtMs <= serverNow()) return J(409, { ok: false, code: "expired", error: "expired", current: v2(p) });
    if (p.version !== body.version) return J(409, { ok: false, code: "pairing_stale", error: "stale", current: v2(p) });
    p.revokedAtMs = serverNow(); p.version++;
    if (mode("revoke") === "lost") throw new TypeError("network lost after commit");
    if (mode("revoke") === "bare") return J(200, { ok: true });
    return J(200, { ok: true, pairing: v2(p) });
  }
  return J(400, { ok: false });
}) as typeof fetch;

w.__dev = {
  log: () => log, state: () => clone(m), mode: (k: string, v: unknown) => { cfg[k] = v; },
  /** Another person changes the stored state (not through this page). */
  external: (what: string, arg?: any) => {
    if (what === "newRun") { run.cur = { showId: "show-main", runId: "run-NEWNEWNEW0987654", issueVersion: 4 }; }
    if (what === "version") { if (run.cur) run.cur.issueVersion = arg ?? 9; }
    if (what === "arm") { const now = serverNow(); m.armings.push({ id: U(++uid), eventId: eventId(), showId: RUN.showId, runId: run.cur!.runId, issueVersion: run.cur!.issueVersion, commands: ["start"], armedAtMs: now, expiresAtMs: now + 600_000, disarmedAtMs: null, disarmReason: null, epoch: ++m.epoch, attemptId: U(++uid) }); }
    if (what === "kill") { for (const a of m.armings) if (!a.disarmedAtMs) { a.disarmedAtMs = serverNow(); a.disarmReason = "disarm"; } m.epoch++; }
    if (what === "revokePairing") { const p = m.pairings.find((x) => x.id === arg)!; p.revokedAtMs = serverNow(); p.version++; }
    if (what === "usePairing") { const p = m.pairings.find((x) => x.id === arg)!; p.usedAtMs = serverNow(); p.version++; }
  },
  codeOf: (label: string) => m.pairings.find((p) => p.label === label)?.code ?? null,
  release: (status?: number) => held.splice(0).forEach((r) => r(status ? J(status, { ok: false, error: "Access withdrawn" }) : undefined)), heldCount: () => held.length,
  releaseReverse: () => held.splice(0).reverse().forEach((r) => r()),
  armGet: (k: string) => { w.__armedGet = k; }, releaseGet: () => w.__armedDone?.(), releaseGets: () => heldGets.splice(0).forEach((r) => r(J(200, view()))), holdGets: () => heldGets.length,
};
let clip = "ok";
Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: async (t: string) => { if (clip === "fail") throw new Error("denied"); if (clip === "slow") await new Promise((r) => setTimeout(r, 400)); w.__clipText = t; } } });
w.__dev.clip = (k: string) => { clip = k; };
