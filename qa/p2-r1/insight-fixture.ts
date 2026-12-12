// In-page world for the F7 screens (R1): the REAL components and the REAL server functions that feed them (buildInsight over the in-memory model, listRecords) behind a disposable
// transport. Access, freshness-QR and notification-preview answers are modelled JSON (their routes have their own unit tests). A model: no RLS, realtime or hosted data.
import { setSessionUserId } from "@/lib/auth/session-identity";
import { makeReadinessFake } from "@/lib/test/readiness-fake-db";
import { buildInsight } from "@/lib/server/insight-data";
import { listRecords } from "@/lib/server/ops-records";
import { KIND_IDS, KINDS, type Kind } from "@/lib/domain/ops-records";
import type { Session } from "@/lib/types";

type Row = Record<string, unknown>;
const w = window as unknown as Record<string, unknown>;
export const cfg = (w.__cfg ?? {}) as { view?: string; long?: boolean; canIssue?: boolean; qr?: string; access?: string; seed?: Record<string, Row[]>; noIssue?: boolean; recordsFail?: boolean; kind?: string };
export const EVENT = "11111111-1111-1111-1111-111111111111";
setSessionUserId("u1");
const fake = makeReadinessFake();
for (const [t, rows] of Object.entries(cfg.seed ?? {})) fake.seed(t, rows);
const LONG = "U".repeat(140);
const item = (id: string, n: number, title: string) => ({ id, order: n, type: "item", title, kicker: null, itemCode: null, presenter: null, presenterRequirement: null, presenterContact: null, sectionLabel: null, partitionId: null, scheduledStart: `2026-11-03T0${5 + n}:00:00.000Z`, scheduledEnd: null, timeIsComputed: n === 3, durationMinutes: 10, audio: { mic: false, track: false }, video: { sidescreen: "none", backdrop: false, pptSide: false }, lights: { hall: null, stage: null }, cameraAngle: null, props: null, curtains: null, stageNotes: null, team: null, notes: null, status: "confirmed", colorTag: null, auditoriumId: null });
export const sessions = [{ id: "s1", sheetName: "a", eventName: "E", dayLabel: "Day 1", sessionLabel: "Main", partitions: [], items: [item("c1", 1, cfg.long ? LONG : "Opening"), item("c2", 2, "Keynote"), item("c3", 3, "Break")] }] as unknown as Session[];
const grants = [{ role: cfg.canIssue === false ? "viewer" : "editor", scope: { kind: "event", id: EVENT } }] as never[];
const J = (s: number, b: unknown) => new Response(JSON.stringify(b), { status: s, headers: { "content-type": "application/json" } });
const log: { url: string; method: string; status: number }[] = [];

window.fetch = (async (input: RequestInfo | URL, init: RequestInit = {}) => {
  const url = String(input);
  const method = (init.method ?? "GET").toUpperCase();
  const done = (s: number, b: unknown) => { log.push({ url, method, status: s }); return J(s, b); };
  if (url.endsWith("/insight")) {
    const loaded = { client: fake.client, grants, role: "editor", sessions, ctx: { eventId: EVENT, userId: "u1", actorName: "Eve Editor", grants, nowIso: new Date().toISOString(), planVersion: 2, cues: {}, fingerprints: {}, showIds: new Set(["s1"]), sections: {} } };
    return done(200, await buildInsight(loaded as never));
  }
  if (url.includes("/reports/")) {
    if (cfg.access === "refused") return done(403, { ok: false });
    if (cfg.access === "error") return done(500, { ok: false });
    const base = { asOf: new Date().toISOString(), scope: cfg.long ? LONG : "One show", basis: "Issued version 3", complete: cfg.access !== "incomplete", limits: ["\"No arrival recorded\" does not prove the cue did not happen.", ...(cfg.access === "incomplete" ? ["The run log could not be read, so every cue shows no arrival recorded. That is not a finding."] : [])] };
    if (url.includes("issued-vs-run")) return done(200, { ok: true, report: { ...base, rows: [{ cueId: "c1", name: cfg.long ? LONG : "Opening", plannedOrder: 1, plannedStart: "09:00", performedAs: 1, actualStart: "2026-11-03T09:02:00Z", actualEnd: null, status: "performed", corrected: false, outOfOrder: false }, { cueId: "c2", name: "Keynote", plannedOrder: 2, plannedStart: "09:10", performedAs: null, actualStart: null, actualEnd: null, status: "no arrival recorded", corrected: false, outOfOrder: false }], performedCount: 1, plannedCount: 2 } });
    if (url.includes("acknowledgements")) return done(200, { ok: true, report: { ...base, version: 3, rows: [{ who: cfg.long ? `${LONG}@example.test` : "a@example.test", hasAccount: true, state: "acknowledged", at: "t" }, { who: "b@example.test", hasAccount: false, state: "no record", at: null }], counts: { acknowledged: 1, opened: 0, delivered: 0, "no record": 1 } } });
    return done(200, { ok: true, report: { ...base, rows: [{ requirement: "Wireless mics", kind: "resource", state: "overridden", owner: "Ana", why: "Venue supplies spares", by: "Eve", at: "t" }] } });
  }
  if (url.endsWith("/access")) {
    const role = (r: string, label = "this event") => ({ role: r, scope: { kind: "event", id: EVENT }, only: null, label });
    if (cfg.access === "error") return done(500, { ok: false });
    return done(200, { ok: true, mine: [role("editor")], roster: cfg.access === "viewer" ? null : [{ who: cfg.long ? `${LONG}@example.test` : "cara@example.test", status: "accepted", grants: [role("viewer"), { role: "caller", scope: { kind: "session", id: "s1" }, only: null, label: "session s1" }] }, { who: "pending@example.test", status: "pending", grants: [role("editor")] }], rosterNote: null });
  }
  if (url.includes("/freshness-qr")) {
    const st = cfg.qr ?? "ready";
    if (st === "ready") return done(200, { ok: true, state: "ready", issue: 3, latest: 3, url: "https://kramflow.test/api/freshness/fixture-token.sig", generatedAt: new Date().toISOString() });
    return done(200, { ok: true, state: st });
  }
  if (url.includes("/notifications") && method === "POST") {
    return done(200, { ok: true, preview: true, impact: { departments: [{ department: "Audio", requirements: [{ id: "r1", title: cfg.long ? LONG : "Wireless mics", owner: "Ana", criticality: "critical" }, { id: "r2", title: "Backdrop video", owner: null, criticality: "important" }] }], people: [{ userId: "u9", label: "Ana Audio", via: "Wireless mics" }, { userId: null, label: "Bo (no account)", via: "Backdrop video" }] }, recipients: [{ label: "Ana Audio", userId: "u9", outcomeLabel: "In the app", outcome: { reason: "Delivered now." } }], requirements: [{ id: "r1", title: cfg.long ? LONG : "Wireless mics", kind: "resource", removedAt: null }, { id: "r2", title: "Backdrop video", kind: "media", removedAt: null }] });
  }
  if (url.includes("/records/checks")) return done(200, { ok: true, enabled: true, sections: [] });
  if (url.includes("notification-prefs")) return done(200, { ok: true, prefs: null });
  if (url.includes("/records") && method === "GET") {
    if (cfg.recordsFail) return done(503, { ok: false });
    const kind = new URL(url, "http://x").searchParams.get("kind") as Kind | null;
    const r = await listRecords(fake.client as never, EVENT, { userId: "u1", manager: true }, { kind: kind ?? undefined });
    if (!r.enabled || !r.ok) return done(503, { ok: false });
    return done(200, { ok: true, enabled: true, records: r.records, viewer: { userId: "u1", manager: true, writable: KIND_IDS.filter((k) => !(KINDS[k] as { systemOnly?: boolean }).systemOnly), planEdit: true } });
  }
  return done(404, { ok: false });
}) as typeof fetch;
w.__h = { log: () => log };
