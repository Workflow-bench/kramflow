import { describe, expect, it } from "vitest";
import fs from "node:fs";
import { buildExternalState, controllerOccupied, minutesToSeconds, positionOf, type CueRow, type LiveRow } from "./state";
import { STALE_AFTER_MS } from "@/lib/control-authority";

// Settings 07 E04: the explicit allowlist, units, cut/order semantics and the honest unknowns. Pure: no database.
const NOW = Date.parse("2026-11-18T12:00:00Z");
const live = (o: Partial<LiveRow> = {}): LiveRow => ({ event_id: "e1", active_session_id: "s1", paused_at: null, progress_by_session: { s1: { currentOrder: 2, startedAt: "2026-11-18T11:55:00Z" } }, version: 7, updated_at: "2026-11-18T11:59:00Z", controller_id: null, controller_claimed_at: null, ...o });
const cue = (n: number, o: Partial<CueRow> = {}): CueRow => ({ id: `c${n}`, sort_order: n, type: "item", name: `Cue ${n}`, duration: n, status: "confirmed", ...o });
const SESSION = { id: "s1", day_label: "Day 1", session_label: "Main" };
const build = (l: LiveRow, rows: CueRow[] | null, o: { complete?: boolean; changed?: boolean; session?: typeof SESSION | null } = {}) =>
  buildExternalState({ eventId: "e1", live: l, session: o.session === undefined ? SESSION : o.session, cues: rows ? { status: "ok", rows, complete: o.complete ?? true } : null, nowMs: NOW, changedDuringRead: o.changed ?? false });

describe("allowlist", () => {
  it("never exposes notes, presenter, alerts, controller ids, item actuals, other sessions or future columns even when the row carries them", () => {
    const dirty = { ...live({ controller_id: "operator-tab-id", controller_claimed_at: "2026-11-18T11:59:50Z" }), notes_overrides: { c2: "PRIVATE NOTE" }, presenter_state: { note: "PRESENTER" }, alert: { text: "ALERT" }, item_actuals: { c1: {} }, internal_future_column: "FUTURE" } as unknown as LiveRow;
    dirty.progress_by_session = { s1: { currentOrder: 2, startedAt: "2026-11-18T11:55:00Z" }, s2: { currentOrder: 9, startedAt: null } };
    const s = build(dirty, [cue(2), cue(3)]);
    const text = JSON.stringify(s);
    for (const secret of ["PRIVATE NOTE", "PRESENTER", "ALERT", "operator-tab-id", "FUTURE", "item_actuals", "notes_overrides", "presenter", "controller_id", "s2"]) expect(text).not.toContain(secret);
    expect(Object.keys(s).sort()).toEqual(["activeSession", "apiVersion", "basis", "controller", "currentCue", "eventId", "hold", "liveStatus", "nextCue", "nextCueStatus", "observedAt", "ok", "position", "stateUpdatedAt", "stateVersion"]);
    expect(Object.keys(s.currentCue!).sort()).toEqual(["durationSeconds", "id", "kind", "name", "order", "planStatus"]);
  });
  it("the source reads explicit columns and never select('*') or a spread of a row", () => {
    const src = fs.readFileSync("lib/server/external-state.ts", "utf8");
    expect(src).not.toMatch(/select\(\s*["'`]\*/);
    expect(src).not.toMatch(/\.\.\.\s*(live|row|data)\b/);
    expect(fs.readFileSync("lib/external-api/state.ts", "utf8")).not.toMatch(/\.\.\.\s*(live|row)\b/);
  });
});

describe("units and cue semantics", () => {
  it("converts stored MINUTES to seconds", () => { expect(minutesToSeconds(5)).toBe(300); expect(minutesToSeconds(0.5)).toBe(30); expect(minutesToSeconds(0)).toBe(0); expect(build(live(), [cue(2, { duration: 12 }), cue(3, { duration: 7 })]).currentCue!.durationSeconds).toBe(720); });
  it("current is the stored position; next is the next row in order that is not cut", () => {
    const s = build(live(), [cue(2), cue(3, { status: "cut" }), cue(4), cue(5)]);
    expect(s.currentCue).toMatchObject({ id: "c2", order: 2 });
    expect(s.nextCue).toMatchObject({ id: "c4", order: 4 });
    expect(s.nextCueStatus).toBe("found");
  });
  it("breaks are reported as breaks, and an unknown plan status is not invented", () => {
    const s = build(live(), [cue(2, { type: "break", status: "weird" }), cue(3)]);
    expect(s.currentCue).toMatchObject({ kind: "break", planStatus: "tbd" });
  });
  it("a current cue that is itself cut says so", () => { expect(build(live(), [cue(2, { status: "cut" }), cue(3)]).currentCue!.planStatus).toBe("cut"); });
  it("does not call the first row current when only the NEXT row exists (exact pointer absent)", () => {
    const s = build(live(), [cue(3), cue(4)]);
    expect(s.currentCue).toBeNull();
    expect(s.position).toMatchObject({ status: "unknown", order: 2 });
    expect(s.nextCueStatus).toBe("unknown");
  });
  it("distinguishes no following cue from an unknown one (window not complete)", () => {
    expect(build(live(), [cue(2)]).nextCueStatus).toBe("none_following");
    expect(build(live(), [cue(2), cue(3, { status: "cut" })]).nextCueStatus).toBe("none_following");
    expect(build(live(), [cue(2)], { complete: false }).nextCueStatus).toBe("unknown");
  });
});

describe("status", () => {
  it("true idle: no active session; or a session selected but not started", () => {
    expect(build(live({ active_session_id: null }), null)).toMatchObject({ liveStatus: "idle", currentCue: null, nextCueStatus: "not_applicable", position: { status: "none" } });
    expect(build(live({ progress_by_session: { s1: { currentOrder: null, startedAt: null } } }), null)).toMatchObject({ liveStatus: "idle", activeSession: { id: "s1" } });
  });
  it("running vs held from the stored pause time", () => {
    expect(build(live(), [cue(2)]).liveStatus).toBe("running");
    expect(build(live({ paused_at: "2026-11-18T11:58:00Z" }), [cue(2)])).toMatchObject({ liveStatus: "held", hold: { active: true, since: "2026-11-18T11:58:00.000Z" } });
  });
  it("a malformed stored position, or an active session that cannot be found, is unknown (not idle)", () => {
    expect(build(live({ progress_by_session: { s1: { currentOrder: "two" } } as never }), null)).toMatchObject({ liveStatus: "unknown", position: { status: "unknown" } });
    expect(build(live({ progress_by_session: [] as never }), null).liveStatus).toBe("unknown");
    expect(build(live(), [cue(2)], { session: null }).liveStatus).toBe("unknown");
    expect(positionOf({ s1: { currentOrder: 0 } }, "s1")).toBe("invalid");
  });
  it("says so when the show moved while the answer was assembled", () => {
    const s = build(live(), [cue(2)], { changed: true });
    expect(s.basis.changedDuringRead).toBe(true);
    expect(s.basis.note).toMatch(/read again/);
    expect(build(live(), [cue(2)]).basis.note).toMatch(/does not show whether any device/);
  });
});

describe("controller occupancy on the server clock, by the live controls' staleness", () => {
  const age = (ms: number) => new Date(NOW - ms).toISOString();
  it("fresh claim is occupied; claim at/after the stale age is not; an ancient timestamp is not 'active forever'", () => {
    expect(controllerOccupied({ controller_id: "x", controller_claimed_at: age(5_000) }, NOW)).toBe(true);
    expect(controllerOccupied({ controller_id: "x", controller_claimed_at: age(STALE_AFTER_MS) }, NOW)).toBe(false);
    expect(controllerOccupied({ controller_id: "x", controller_claimed_at: "2020-01-01T00:00:00Z" }, NOW)).toBe(false);
    expect(controllerOccupied({ controller_id: null, controller_claimed_at: age(1) }, NOW)).toBe(false);
  });
  it("an unreadable claim time is unknown rather than a verdict", () => { expect(controllerOccupied({ controller_id: "x", controller_claimed_at: null }, NOW)).toBe("unknown"); expect(controllerOccupied({ controller_id: "x", controller_claimed_at: "garbage" }, NOW)).toBe("unknown"); });
  it("the stale age mirrors the live action's own constant, and no holder identity is returned", () => {
    expect(fs.readFileSync("lib/server/live-action.ts", "utf8")).toMatch(new RegExp(`const CONTROLLER_STALE_MS = ${STALE_AFTER_MS.toLocaleString("en-US").replace(/,/g, "_")}`));
    expect(JSON.stringify(build(live({ controller_id: "operator-tab-id", controller_claimed_at: age(1000) }), [cue(2)]).controller)).toBe(JSON.stringify({ occupied: true, staleAfterSeconds: 45 }));
  });
});
