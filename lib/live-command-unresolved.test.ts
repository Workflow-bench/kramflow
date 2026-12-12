import { describe, expect, it } from "vitest";
import { LiveCommandClient } from "./live-command-client";

// R1 / F1. Several unknown commands at once: each keeps its own record, and nothing that happens to one (resend
// accepted or rejected, check, dismissal, a second resend, disposal) touches another. Scripted transport, no server.
const ok = (state: Record<string, unknown>, receipt = true) => new Response(JSON.stringify({ ok: true, state, receipt: { idempotent: receipt } }), { status: 200 });
const refuse = (status: number, code: string) => new Response(JSON.stringify({ ok: false, code, error: code }), { status });
const flush = async () => {
  for (let n = 0; n < 30; n++) await Promise.resolve();
};

type Wire = { body: Record<string, unknown>; resolve: (r: Response) => void; reject: (e: unknown) => void };
function rig() {
  let ids = 0;
  const wire: Wire[] = [];
  const rows: Record<string, unknown>[] = [];
  const client = new LiveCommandClient({
    eventId: "e1",
    newId: () => `00000000-0000-4000-8000-${String(++ids).padStart(12, "0")}`,
    now: () => Date.now(),
    setTimeout: (fn, ms) => setTimeout(fn, ms),
    clearTimeout: (h) => clearTimeout(h as never),
    applyRow: (r) => void rows.push(r),
    fetch: ((url: string, init?: RequestInit) => {
      if (String(url).startsWith("/api/live/commands/")) return Promise.resolve(new Response(JSON.stringify({ ok: true, status: "not_recorded" })));
      return new Promise<Response>((resolve, reject) => wire.push({ body: JSON.parse(String(init!.body)), resolve, reject }));
    }) as typeof fetch,
  });
  client.setReceiptsHint(true);
  const lose = (i: number) => wire[i].reject(new TypeError("lost"));
  const ids3 = (c = client) => c.getAllUnresolved().map((u) => u.action);
  return { client, wire, rows, lose, ids3 };
}
const idOf = (r: ReturnType<typeof rig>, action: string) => r.client.getAllUnresolved().find((u) => u.action === action)!.commandId;

describe("several unresolved commands are all kept", () => {
  it("two simultaneous first sends that both lose their answers leave two records, each its own command id", async () => {
    const r = rig();
    const a = r.client.send({ action: "correctTimer", deltaSeconds: 30 });
    const b = r.client.send({ action: "togglePause" });
    await flush();
    r.lose(1);
    r.lose(0);
    expect(await Promise.all([a, b])).toEqual([false, false]);
    expect(r.ids3().sort()).toEqual(["correctTimer", "togglePause"]);
    expect(new Set(r.client.getAllUnresolved().map((u) => u.commandId)).size).toBe(2);
    expect(r.client.getAllUnresolved().every((u) => u.idempotent)).toBe(true); // both were sent requiring a receipt
  });

  it("A's resend is in flight, B goes unknown, A is accepted: B stays, A is gone", async () => {
    const r = rig();
    const a = r.client.send({ action: "correctTimer", deltaSeconds: 30 });
    await flush();
    r.lose(0);
    await a;
    const resend = r.client.sendAgain(idOf(r, "correctTimer"));
    await flush();
    const b = r.client.send({ action: "togglePause" });
    await flush();
    r.lose(2); // B's answer is lost
    await b;
    expect(r.ids3().sort()).toEqual(["correctTimer", "togglePause"]);
    expect(r.client.getAllUnresolved().find((u) => u.action === "correctTimer")!.resending).toBe(true);
    r.wire[1].resolve(ok({ version: 5 }));
    expect(await resend).toBe(true);
    expect(r.ids3()).toEqual(["togglePause"]); // B was not cleared by A finishing
    expect(r.client.getUnresolved()!.action).toBe("togglePause"); // the single-record adapter shows B
  });

  it("reversed completion order: B's own resend finishes first, then A's; each removes only itself", async () => {
    const r = rig();
    const a = r.client.send({ action: "correctTimer", deltaSeconds: 30 });
    const b = r.client.send({ action: "togglePause" });
    await flush();
    r.lose(0);
    r.lose(1);
    await Promise.all([a, b]);
    const [ua, ub] = [idOf(r, "correctTimer"), idOf(r, "togglePause")];
    const ra = r.client.sendAgain(ua);
    const rb = r.client.sendAgain(ub);
    await flush();
    r.wire[3].resolve(ok({ version: 8 })); // B's resend first
    expect(await rb).toBe(true);
    expect(r.ids3()).toEqual(["correctTimer"]);
    r.wire[2].resolve(ok({ version: 9 }));
    expect(await ra).toBe(true);
    expect(r.ids3()).toEqual([]);
  });

  it("A's resend is REFUSED while B is unknown: BOTH stay unknown (a refused retry proves nothing about A's first attempt), A says why", async () => {
    const r = rig();
    const a = r.client.send({ action: "correctTimer", deltaSeconds: 30 });
    await flush();
    r.lose(0);
    await a;
    const resend = r.client.sendAgain();
    await flush();
    const b = r.client.send({ action: "togglePause" });
    await flush();
    r.lose(2);
    await b;
    r.wire[1].resolve(refuse(409, "receipts_required"));
    expect(await resend).toBe(false);
    expect(r.ids3().sort()).toEqual(["correctTimer", "togglePause"]);
    const A = r.client.getAllUnresolved().find((u) => u.action === "correctTimer")!;
    expect(A).toMatchObject({ resending: false, retryRefused: { code: "receipts_required" } });
    expect(A.body.requireReceipt).toBe(true); // same frozen body, still demands a receipt
    expect(r.client.getAllUnresolved().find((u) => u.action === "togglePause")!.retryRefused).toBeNull(); // B untouched
    expect(r.client.getLastOutcome()).toMatchObject({ kind: "rejected", code: "receipts_required" }); // the retry's own answer
  });

  it("a resend that fails again keeps its OWN record (and its place), and does not disturb a neighbour", async () => {
    const r = rig();
    const a = r.client.send({ action: "correctTimer", deltaSeconds: 30 });
    const b = r.client.send({ action: "togglePause" });
    await flush();
    r.lose(0);
    r.lose(1);
    await Promise.all([a, b]);
    const first = r.client.getAllUnresolved().map((u) => u.commandId);
    const resend = r.client.sendAgain(first[0]);
    await flush();
    r.lose(2);
    expect(await resend).toBe(false);
    expect(r.client.getAllUnresolved().map((u) => u.commandId)).toEqual(first);
    expect(r.client.getAllUnresolved().every((u) => !u.resending)).toBe(true);
  });

  it("a double resend of one command sends once; the second call is refused while the first is in flight", async () => {
    const r = rig();
    const a = r.client.send({ action: "correctTimer", deltaSeconds: 30 });
    await flush();
    r.lose(0);
    await a;
    const id = idOf(r, "correctTimer");
    const one = r.client.sendAgain(id);
    const two = r.client.sendAgain(id);
    await flush();
    expect(await two).toBe(false);
    expect(r.wire).toHaveLength(2);
    expect(r.client.canSendAgain(id)).toBe(false);
    r.wire[1].resolve(ok({ version: 3 }));
    expect(await one).toBe(true);
    expect(r.wire[1].body).toEqual(r.wire[0].body); // same id, same frozen body, still requires a receipt
    expect(r.wire[1].body.requireReceipt).toBe(true);
  });

  it("check and dismiss act on the command named, and a check finishing after its command was dismissed changes nothing", async () => {
    const r = rig();
    const a = r.client.send({ action: "correctTimer", deltaSeconds: 30 });
    const b = r.client.send({ action: "togglePause" });
    await flush();
    r.lose(0);
    r.lose(1);
    await Promise.all([a, b]);
    const [ua, ub] = r.client.getAllUnresolved().map((u) => u.commandId);
    const checking = r.client.check(ua);
    r.client.dismiss(ua); // dismissed while the look is in flight
    await checking;
    expect(r.client.getAllUnresolved().map((u) => u.commandId)).toEqual([ub]);
    expect(r.client.getAllUnresolved()[0].looked).toBeNull();
    await r.client.check(ub);
    expect(r.client.getAllUnresolved()[0].looked?.text).toContain("no record of this command");
    r.client.dismiss(ub);
    expect(r.ids3()).toEqual([]);
  });

  it("disposal during a resend: nothing is applied or cleared afterwards, and no further request is sent", async () => {
    const r = rig();
    const a = r.client.send({ action: "correctTimer", deltaSeconds: 30 });
    await flush();
    r.lose(0);
    await a;
    const resend = r.client.sendAgain();
    await flush();
    r.client.dispose();
    r.wire[1].resolve(ok({ version: 9 }));
    expect(await resend).toBe(false);
    expect(r.rows).toEqual([]); // the late row was not applied
    expect(await r.client.sendAgain()).toBe(false);
    expect(r.wire).toHaveLength(2);
  });

  it("a command first sent WITHOUT a receipt requirement can be looked at but never sent again", async () => {
    const r = rig();
    r.client.setReceiptsHint(false);
    const a = r.client.send({ action: "correctTimer", deltaSeconds: 30 });
    await flush();
    r.lose(0);
    await a;
    const u = r.client.getUnresolved()!;
    expect(u.idempotent).toBe(false);
    expect(r.client.canSendAgain(u.commandId)).toBe(false);
    expect(await r.client.sendAgain(u.commandId)).toBe(false);
    expect(r.wire).toHaveLength(1);
    await r.client.check(u.commandId);
    expect(r.client.getUnresolved()!.looked!.text).toContain("without a receipt requirement");
  });

  it("an unknown first attempt never inherits 'receipts work' from other commands' answers", async () => {
    const r = rig();
    // a legacy-only server answers command 1 with idempotent:false, then command 2 is lost
    const one = r.client.send({ action: "togglePause" });
    await flush();
    r.wire[0].resolve(ok({ version: 2 }, false));
    await one;
    const two = r.client.send({ action: "correctTimer", deltaSeconds: 30 });
    await flush();
    expect(r.wire[1].body.requireReceipt).toBeUndefined(); // the hint followed the server's last statement
    r.lose(1);
    await two;
    expect(r.client.getUnresolved()!.idempotent).toBe(false);
  });
});
