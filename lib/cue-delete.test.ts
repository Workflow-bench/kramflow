import { describe, expect, it } from "vitest";
import { DELETE_SEND_DELAY_MS, UNDO_WINDOW_MS, deleteNotice, judgeDelete, sendDeletes } from "./cue-delete";

const answer = (status: number | "network") => (async () => { if (status === "network") throw new TypeError("offline"); return new Response("{}", { status }); }) as unknown as typeof fetch;

describe("cue delete: the DELETE is judged by the server's answer (KF-04)", () => {
  it("is sent only after the Undo window has closed", () => {
    expect(DELETE_SEND_DELAY_MS).toBeGreaterThan(UNDO_WINDOW_MS);
  });
  it("judges every kind of answer", () => {
    expect(judgeDelete(200)).toBe("deleted");
    expect(judgeDelete(204)).toBe("deleted");
    expect(judgeDelete(404)).toBe("deleted"); // already gone: the row stays hidden
    for (const s of [400, 401, 403, 409, 422]) expect(judgeDelete(s)).toBe("refused");
    for (const s of [500, 502, 503, null]) expect(judgeDelete(s)).toBe("unknown");
  });
  it("a refusal restores the row and says why; it never reads as success", () => {
    const n = deleteNotice([{ id: "a", verdict: "refused", status: 403 }]);
    expect(n.restoreIds).toEqual(["a"]);
    expect(n.reload).toBe(false);
    expect(n.message).toMatch(/permission/);
    expect(deleteNotice([{ id: "a", verdict: "refused", status: 409 }]).message).toMatch(/refused the delete \(409\)/);
  });
  it("an unknown outcome reloads from the server and is never read as 'nothing changed'", () => {
    const n = deleteNotice([{ id: "a", verdict: "unknown", status: 500 }]);
    expect(n.restoreIds).toEqual([]);
    expect(n.reload).toBe(true);
    expect(n.message).not.toMatch(/nothing (was )?changed/i);
  });
  it("a fully confirmed delete adds no message", () => {
    expect(deleteNotice([{ id: "a", verdict: "deleted", status: 200 }, { id: "b", verdict: "deleted", status: 404 }])).toEqual({ restoreIds: [], reload: false, message: null });
  });
  it("a mixed bulk delete restores only the refused rows", () => {
    const n = deleteNotice([{ id: "a", verdict: "deleted", status: 200 }, { id: "b", verdict: "refused", status: 403 }, { id: "c", verdict: "unknown", status: null }]);
    expect(n.restoreIds).toEqual(["b"]);
    expect(n.reload).toBe(true);
  });
  it("sendDeletes reports status per id, encodes ids and survives a network failure", async () => {
    const seen: string[] = [];
    const f = (async (u: string) => { seen.push(u); return new Response("{}", { status: u.includes("bad") ? 403 : 200 }); }) as unknown as typeof fetch;
    expect(await sendDeletes(["ok", "bad"], "e 1", { fetchImpl: f })).toEqual([{ id: "ok", verdict: "deleted", status: 200 }, { id: "bad", verdict: "refused", status: 403 }]);
    expect(seen[0]).toBe("/api/programs/ok?eventId=e%201");
    expect(await sendDeletes(["x"], "e", { fetchImpl: answer("network") })).toEqual([{ id: "x", verdict: "unknown", status: null }]);
  });
});

import { ATTEMPT_TTL_MS, attemptNotice, recordDeleteAttempts, settleDeleteAttempts, type DeleteAttempt } from "./cue-delete";

function memoryStorage() {
  const m = new Map<string, string>();
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), removeItem: (k: string) => void m.delete(k), m };
}
const att = (id: string, sessionId = "s1", at = 1000): DeleteAttempt => ({ id, name: `Cue ${id}`, sessionId, at });

describe("attempted dispatch versus confirmed deletion (KF-04)", () => {
  it("a cue the server no longer has was deleted; one it still has was not", () => {
    const st = memoryStorage();
    recordDeleteAttempts(st, "e1", [att("a"), att("b")]);
    const out = settleDeleteAttempts(st, "e1", "s1", new Set(["b", "c"]), 2000);
    expect(out.confirmed.map((a) => a.id)).toEqual(["a"]);
    expect(out.stillThere.map((a) => a.id)).toEqual(["b"]);
    expect(attemptNotice(out)).toMatch(/"Cue b" did not go through/);
  });
  it("reports nothing when every attempt is confirmed", () => {
    const st = memoryStorage();
    recordDeleteAttempts(st, "e1", [att("a")]);
    expect(attemptNotice(settleDeleteAttempts(st, "e1", "s1", new Set(), 2000))).toBeNull();
  });
  it("reports each outcome once: a second load of the same session finds nothing to settle", () => {
    const st = memoryStorage();
    recordDeleteAttempts(st, "e1", [att("a")]);
    expect(settleDeleteAttempts(st, "e1", "s1", new Set(["a"]), 2000).stillThere).toHaveLength(1);
    const again = settleDeleteAttempts(st, "e1", "s1", new Set(["a"]), 3000);
    expect(again.stillThere).toHaveLength(0);
    expect(again.confirmed).toHaveLength(0);
  });
  it("repeated reloads merge into one record, newest wins", () => {
    const st = memoryStorage();
    recordDeleteAttempts(st, "e1", [att("a", "s1", 1000)]);
    recordDeleteAttempts(st, "e1", [att("a", "s1", 1500), att("b")]);
    const out = settleDeleteAttempts(st, "e1", "s1", new Set(["a", "b"]), 2000);
    expect(out.stillThere.map((a) => a.id).sort()).toEqual(["a", "b"]);
  });
  it("another session's record is kept untouched until that session is opened", () => {
    const st = memoryStorage();
    recordDeleteAttempts(st, "e1", [att("a", "s1"), att("x", "s2")]);
    settleDeleteAttempts(st, "e1", "s1", new Set(), 2000);
    const later = settleDeleteAttempts(st, "e1", "s2", new Set(["x"]), 2500);
    expect(later.stillThere.map((a) => a.id)).toEqual(["x"]);
  });
  it("a record older than the lifetime is dropped without a notice", () => {
    const st = memoryStorage();
    recordDeleteAttempts(st, "e1", [att("a", "s1", 1000)]);
    const out = settleDeleteAttempts(st, "e1", "s1", new Set(["a"]), 1000 + ATTEMPT_TTL_MS + 1);
    expect(out.stillThere).toHaveLength(0);
    expect(st.m.size).toBe(0);
  });
  it("another event's record is never read", () => {
    const st = memoryStorage();
    recordDeleteAttempts(st, "e1", [att("a")]);
    expect(settleDeleteAttempts(st, "e2", "s1", new Set(["a"]), 2000).stillThere).toHaveLength(0);
    expect(st.m.size).toBe(1);
  });
  it("broken storage never throws", () => {
    const bad = { getItem: () => { throw new Error("x"); }, setItem: () => { throw new Error("x"); }, removeItem: () => { throw new Error("x"); } };
    expect(() => recordDeleteAttempts(bad, "e1", [att("a")])).not.toThrow();
    expect(settleDeleteAttempts(bad, "e1", "s1", new Set(), 2000)).toEqual({ confirmed: [], stillThere: [] });
  });
  it("names are clipped for many cues", () => {
    const out = { confirmed: [], stillThere: [att("a"), att("b"), att("c"), att("d")] };
    expect(attemptNotice(out)).toMatch(/"Cue a", "Cue b" and 2 more/);
  });
});
