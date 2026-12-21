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
