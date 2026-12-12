import { describe, expect, it } from "vitest";
import { ACCOUNT_SCHEMA, REVOKE_ONE_REASON, UNAVAILABLE_NOTES, describeUserAgent, parseAccountSessions } from "./account-sessions";

const ACC = "11111111-1111-4111-8111-111111111111";
const e = (over: Record<string, unknown> = {}) => ({ sessionId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", browser: "Chrome", system: "macOS", startedAtMs: Date.UTC(2026, 10, 25, 10), refreshedAtMs: Date.UTC(2026, 10, 25, 11), expiresAtMs: null, current: true, ...over });
const body = (dir: unknown = { available: true, complete: true, total: 1, currentVerified: true, entries: [e()] }, over: Record<string, unknown> = {}) => ({ ok: true, schema: ACCOUNT_SCHEMA, version: 1, accountId: ACC, capturedAt: "2026-11-25T12:00:00.000Z", directory: dir, capabilities: { signOutHere: true, signOutEverywhere: true, revokeOne: { available: false, reason: REVOKE_ONE_REASON } }, ...over });
const kind = (b: unknown, acc = ACC) => parseAccountSessions(b, acc).kind;

const D = (entries: unknown[], over: Record<string, unknown> = {}) => ({ available: true, complete: true, total: entries.length, currentVerified: true, entries, ...over });
describe("parseAccountSessions (D01, R1 M3)", () => {
  it("accepts a complete list, unknown timestamps as unknown, and an unavailable directory only with its exact reason and words", () => {
    expect(kind(body())).toBe("ok");
    const p = parseAccountSessions(body(D([e({ refreshedAtMs: null, startedAtMs: null })])), ACC);
    expect(p.kind === "ok" && p.value.directory.available && p.value.directory.entries[0].refreshedAtMs).toBeNull();
    for (const reason of ["not_installed", "provider_unsupported"] as const) expect(kind(body({ available: false, reason, note: UNAVAILABLE_NOTES[reason] }))).toBe("ok");
  });
  it("refuses another account, a missing/wrong envelope, a bad time and a changed note", () => {
    expect(kind(body(), "someone-else")).toBe("invalid");
    expect(kind(body(), "")).toBe("invalid");
    for (const over of [{ ok: false }, { schema: "x" }, { version: 2 }, { accountId: "22222222-2222-4222-8222-222222222222" }, { capturedAt: "yesterday" }, { capturedAt: "1970-01-01T00:00:00Z" }, { capturedAt: 5 }]) expect(kind(body(undefined, over))).toBe("invalid");
    expect(kind(null)).toBe("invalid"); expect(kind([])).toBe("invalid"); expect(kind({ ok: true })).toBe("invalid");
    expect(kind(body({ available: false, reason: "not_installed", note: "something else" }))).toBe("invalid");
    expect(kind(body({ available: false, reason: "no_auth_directory", note: "x" }))).toBe("invalid");
  });
  it("never turns a missing entries list into an empty one, and never an epoch or non-finite time into a date", () => {
    expect(kind(body({ available: true, complete: true, total: 1, currentVerified: true }))).toBe("invalid");
    expect(kind(body(D([])))).toBe("invalid");
    expect(kind(body(D([], { currentVerified: false })))).toBe("invalid");
    expect(kind(body({ available: true, total: 1, currentVerified: true, entries: [e()] }))).toBe("invalid"); // no complete flag
    for (const t of [0, NaN, Infinity, -1, 1.5, "2026", Date.UTC(1999, 0, 1), Date.UTC(2200, 0, 1)]) expect(kind(body(D([e({ refreshedAtMs: t })])))).toBe("invalid");
    expect(kind(body(D([e({ expiresAtMs: undefined })])))).toBe("invalid");
  });
  it("validates identity, duplicates, current markers, labels and the size bound", () => {
    expect(kind(body(D([e({ sessionId: "not-a-uuid" })])))).toBe("invalid");
    const b2 = e({ sessionId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", current: false });
    expect(kind(body(D([e(), b2])))).toBe("ok");
    expect(kind(body(D([e(), e()])))).toBe("invalid"); // duplicate id
    expect(kind(body(D([e({ current: false }), b2])))).toBe("invalid"); // verified but none marked
    expect(kind(body(D([e(), { ...b2, current: true }])))).toBe("invalid"); // two current
    expect(kind(body(D([e({ current: false })], { currentVerified: false })))).toBe("ok");
    expect(kind(body(D([e()], { currentVerified: false })))).toBe("invalid"); // unverified but one marked
    expect(kind(body(D([e({ browser: "<script>" })])))).toBe("invalid");
    expect(kind(body(D([e({ system: "x".repeat(500) })])))).toBe("invalid");
    const many = (n: number) => Array.from({ length: n }, (_, i) => e({ sessionId: `aaaaaaaa-aaaa-4aaa-8aaa-${String(i).padStart(12, "0")}`, current: i === 0 }));
    expect(kind(body(D(many(51))))).toBe("ok"); // 50 newest + the older current one
    expect(kind(body(D(many(52))))).toBe("invalid"); // more rows than the helper can ever return
  });
  it("a list is 'complete' only when it holds every session: 49/50/51, a capped list is partial with its total, and the total must agree with the flag", () => {
    const many = (n: number, cur = 0) => Array.from({ length: n }, (_, i) => e({ sessionId: `aaaaaaaa-aaaa-4aaa-8aaa-${String(i).padStart(12, "0")}`, current: i === cur }));
    for (const n of [49, 50]) { const p = parseAccountSessions(body(D(many(n))), ACC); expect(p.kind === "ok" && p.value.directory.available && p.value.directory.complete).toBe(true); }
    // 51 sessions exist: 50 newest rows (current among them) -> partial, total 51
    const part = parseAccountSessions(body(D(many(50), { complete: false, total: 51 })), ACC);
    expect(part.kind === "ok" && part.value.directory.available && [part.value.directory.complete, part.value.directory.total, part.value.directory.entries.length]).toEqual([false, 51, 50]);
    // the OLDEST session is the current one: 50 newest + that one = 51 rows of 51 -> complete; with 60 existing -> partial but the current marker is there
    expect(kind(body(D(many(51), { complete: false, total: 60 })))).toBe("ok");
    // contradictions
    expect(kind(body(D(many(50), { complete: true, total: 51 })))).toBe("invalid"); // capped list called complete
    expect(kind(body(D(many(50), { complete: false, total: 50 })))).toBe("invalid"); // complete list called partial
    expect(kind(body(D(many(50), { complete: false, total: 49 })))).toBe("invalid"); // total below what is shown
    expect(kind(body(D(many(50), { complete: false, total: 1.5 })))).toBe("invalid");
    expect(kind(body(D(many(50), { complete: false, total: "51" })))).toBe("invalid");
    // a partial list that has no current row is NOT given a marker
    const noCur = many(50).map((x) => ({ ...x, current: false }));
    expect(kind(body(D(noCur, { complete: false, total: 52, currentVerified: false })))).toBe("ok");
    expect(kind(body(D(noCur, { complete: false, total: 52, currentVerified: true })))).toBe("invalid");
  });
  it("per-action capabilities must be consistent: sign-out actions are always offered, a claimed per-session revoke is unexpected, a changed reason is invalid", () => {
    expect(kind(body(undefined, { capabilities: { signOutHere: true, signOutEverywhere: true, revokeOne: { available: true } } }))).toBe("unexpected");
    expect(kind(body(undefined, { capabilities: { signOutHere: true, signOutEverywhere: true, revokeOne: { available: false, reason: "because" } } }))).toBe("invalid");
    expect(kind(body(undefined, { capabilities: { signOutHere: false, signOutEverywhere: true, revokeOne: { available: false, reason: REVOKE_ONE_REASON } } }))).toBe("invalid");
    expect(kind(body(undefined, { capabilities: undefined }))).toBe("invalid");
  });
});

describe("describeUserAgent (D05 hints only)", () => {
  it("reduces a browser's own report to two allowlisted words and shows nothing else", () => {
    expect(describeUserAgent("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Version/17.0 Safari/605.1.15")).toEqual({ browser: "Safari", system: "macOS" });
    expect(describeUserAgent("Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/130.0 Safari/537.36 Edg/130.0")).toEqual({ browser: "Edge", system: "Windows" });
    expect(describeUserAgent("Mozilla/5.0 (X11; Linux x86_64; rv:130.0) Gecko/20100101 Firefox/130.0")).toEqual({ browser: "Firefox", system: "Linux" });
    expect(describeUserAgent("Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) Safari/604.1")).toEqual({ browser: "Safari", system: "iOS" });
    expect(describeUserAgent(null)).toEqual({ browser: "Other browser", system: "Unknown system" });
    expect(describeUserAgent("x".repeat(100_000))).toEqual({ browser: "Other browser", system: "Unknown system" });
  });
});

import { readSessionDirectory, revokeImpact } from "./session-directory";
describe("session-directory wording (D04)", () => {
  it("never tells a person to remove someone from an event for a lost device, and never promises that anything stops saving", () => {
    const note = readSessionDirectory().available === false ? (readSessionDirectory() as { note: string }).note : "";
    expect(note).not.toMatch(/remove the person|Collaborators|stops saving|instant/i);
    const list = [{ sessionId: "a", deviceLabel: "Stage iPad", lastSeenAtMs: 1, current: false }, { sessionId: "b", deviceLabel: "Laptop", lastSeenAtMs: 2, current: true }];
    expect(revokeImpact(list[0], list)).not.toMatch(/stops saving|Anything it had open/i);
    expect(revokeImpact(list[0], list)).toContain("1 other session stays signed in");
    expect(revokeImpact(list[1], list)).toContain("session you are using");
  });
});
