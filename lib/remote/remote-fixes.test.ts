import { describe, expect, it } from "vitest";
import { readBroadcastOutcome, validateAccepted } from "@/lib/remote/broadcast-outcome";
import { parseRuns } from "@/lib/use-run-identity";

const J = (s: number, b: unknown) => new Response(JSON.stringify(b), { status: s });
describe("broadcast outcome (R04): only a whole success envelope proves a saved broadcast", () => {
  it("accepted", async () => { expect(await readBroadcastOutcome(J(201, { ok: true, broadcast: { id: "b1" } }))).toEqual({ kind: "accepted", id: "b1" }); });
  it("no answer, 5xx, empty, partial, corrupt and a body that never ends are UNKNOWN", async () => {
    for (const r of [null, J(500, { ok: false }), J(503, {}), new Response("", { status: 200 }), J(200, { ok: true }), J(200, { ok: true, broadcast: {} }), J(200, { ok: false }), new Response("<html>", { status: 200 }), J(200, [])]) expect((await readBroadcastOutcome(r)).kind).toBe("unknown");
    const hang = new Response(new ReadableStream({ start() { /* never ends */ } }), { status: 200 });
    expect((await readBroadcastOutcome(hang, 20)).kind).toBe("unknown");
  });
  it("a 4xx is a definite refusal", async () => {
    expect(await readBroadcastOutcome(J(403, { ok: false }))).toMatchObject({ kind: "refused", status: 403 });
    expect((await readBroadcastOutcome(J(400, {}))).kind).toBe("refused");
  });
  it("validateAccepted", () => { expect(validateAccepted({ ok: true, broadcast: { id: "x" } })).toEqual({ id: "x" }); expect(validateAccepted({ ok: true, broadcast: { id: "" } })).toBeNull(); });
});
describe("run read (R07): disabled, none, known and malformed are kept apart", () => {
  it("parses", () => {
    expect(parseRuns({ ok: true, enabled: false })).toEqual({ enabled: false });
    expect(parseRuns({ ok: true, enabled: true, run: null })).toEqual({ enabled: true, runId: null });
    expect(parseRuns({ ok: true, enabled: true, run: { id: "r1" } })).toEqual({ enabled: true, runId: "r1" });
    expect(parseRuns({ ok: true, enabled: true, run: undefined })).toBeNull();
    for (const bad of [null, {}, { ok: true }, { ok: true, enabled: true }, { ok: true, enabled: true, run: {} }, { ok: true, enabled: true, run: { id: 5 } }, { ok: false, enabled: true }, []]) expect(parseRuns(bad)).toBeNull();
  });
});
