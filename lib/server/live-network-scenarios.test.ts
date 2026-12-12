import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// KF-260: the REAL command client talking to the REAL server handlers (PATCH /api/live and the command check) through a bridge that
// injects network faults: a request that never arrives, an answer that is lost after the server applied it, a body that stalls, a
// partition that swallows several commands, duplicates. The rule under test: an uncertain non-idempotent Go is NEVER replayed blindly;
// recovery only ever looks (by command id) and only sends again when the server can prove a repeat is a replay.
// Everything is in-process models (lib/server/live-fake-db.ts): real code, no real network, no real database.
vi.mock("server-only", () => ({}));
import { makeFakeLive } from "./live-fake-db";
import { LiveCommandClient } from "@/lib/live-command-client";

const fake = makeFakeLive();
const db = fake.db;
const h = vi.hoisted(() => ({ supabase: null as unknown }));
h.supabase = fake.supabase;
vi.mock("@/lib/supabase/server", () => ({ supabaseAdmin: () => h.supabase }));
vi.mock("@/lib/server/require-event-access", () => ({ requireEventAccess: async (eventId: string) => ({ userId: "u-owner", eventId, role: "owner" }) }));
vi.mock("@/lib/server/capabilities", async (orig) => ({ ...(await orig<object>()), loadScopedGrants: async () => [] }));
vi.mock("@/lib/server/activity-log", () => ({ logActivity: async () => {}, logActivityAs: async () => {} }));
vi.mock("@/lib/server/user-display-name", () => ({ getUserDisplayName: async () => "Pat" }));
const { PATCH } = await import("@/app/api/live/route");
const { GET: CHECK } = await import("@/app/api/live/commands/[commandId]/route");

type Mode = "ok" | "drop-request" | "drop-response" | "hang-body" | "partition";
let mode: Mode;
const wire: { url: string; mode: Mode }[] = [];
const A = "op-aaaa1111";
const order = () => (db.live.progress_by_session as Record<string, { currentOrder: number }>)["session-a"].currentOrder;

async function bridge(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const url = String(input);
  wire.push({ url, mode });
  if (mode === "drop-request" || mode === "partition") throw new TypeError("fixture: the request never arrived");
  let res: Response;
  if (url.startsWith("/api/live/commands/")) {
    const id = url.split("/").pop()!.split("?")[0];
    res = (await CHECK(new Request(`http://x${url}`), { params: Promise.resolve({ commandId: id }) })) as Response;
  } else {
    res = (await PATCH(new Request("http://x/api/live", { method: "PATCH", body: String(init!.body) }))) as Response;
  }
  if (mode === "drop-response") throw new TypeError("fixture: the answer was lost after the server applied it");
  if (mode === "hang-body") return new Response(new ReadableStream({ start() {} }), { status: res.status });
  return res;
}
let ids = 0;
function makeClient() {
  return new LiveCommandClient({
    eventId: "event-a",
    fetch: bridge as typeof fetch,
    newId: () => `00000000-0000-4000-8000-${String(++ids).padStart(12, "0")}`,
    now: () => Date.now(),
    setTimeout: (fn, ms) => setTimeout(fn, Math.min(ms, 60)), // the 15 s / 8 s deadlines, shortened
    clearTimeout: (x) => clearTimeout(x as never),
    applyRow: () => {},
  });
}
const withReceipts = () => {
  const c = makeClient();
  c.setReceiptsHint(true);
  return c;
};

beforeEach(() => {
  fake.reset(A);
  mode = "ok";
  wire.length = 0;
  process.env.LIVE_COMMAND_RECEIPTS = "on";
});
afterEach(() => {
  delete process.env.LIVE_COMMAND_RECEIPTS;
});

describe("uncertain commands are looked at, never replayed blindly", () => {
  it("SKIP applied, the answer lost: unknown, nothing is resent by itself, the check by id finds it applied, and sending the same command again is a replay: one cue passed, not two", async () => {
    const c = withReceipts();
    mode = "drop-response";
    expect(await c.send({ action: "skipCue", reason: "Running late", clientId: A })).toBe(false);
    expect(c.getLastOutcome()).toMatchObject({ kind: "unknown" });
    expect(order()).toBe(3); // the server DID apply it once
    expect(wire.filter((w) => w.url === "/api/live")).toHaveLength(1); // and nothing was sent again on its own
    mode = "ok";
    await c.check();
    expect(c.getUnresolved()!.looked!.text).toMatch(/applied/i);
    expect(await c.sendAgain()).toBe(true); // allowed only because the first attempt demanded a receipt
    expect(order()).toBe(3); // a replay: it did not skip another cue
  });
  it("the request NEVER ARRIVED: the check says there is no record, and sending again applies it exactly once", async () => {
    const c = withReceipts();
    mode = "drop-request";
    expect(await c.send({ action: "next", maxOrder: 5, clientId: A })).toBe(false);
    expect(order()).toBe(1);
    mode = "ok";
    await c.check();
    expect(c.getUnresolved()!.looked!.text).toMatch(/no record/i);
    expect(await c.sendAgain()).toBe(true);
    expect(order()).toBe(2);
  });
  it("a body that STALLS after the server applied it: the deadline makes it unknown, not accepted, and not resent", async () => {
    const c = withReceipts();
    mode = "hang-body";
    expect(await c.send({ action: "next", maxOrder: 5, clientId: A })).toBe(false);
    expect(c.getLastOutcome()).toMatchObject({ kind: "unknown", why: "timeout" });
    expect(order()).toBe(2);
    expect(wire.filter((w) => w.url === "/api/live")).toHaveLength(1);
  });
  it("a PARTITION that swallows three commands leaves three unknowns and ZERO automatic duplicates; on reconnect only a person's check/send-again moves anything", async () => {
    const c = withReceipts();
    mode = "partition";
    await Promise.all([c.send({ action: "next", maxOrder: 5, clientId: A }), c.send({ action: "togglePause", clientId: A }), c.send({ action: "skipCue", reason: "Running late", clientId: A })]);
    expect(c.getAllUnresolved()).toHaveLength(3);
    expect(order()).toBe(1);
    mode = "ok"; // the network comes back
    await new Promise((r) => setTimeout(r, 100));
    expect(order()).toBe(1); // nothing moved by itself
    expect(wire.filter((w) => w.url === "/api/live").every((w) => w.mode === "partition")).toBe(true);
    // the person decides: resend ONE of them (the Next)
    const next = c.getAllUnresolved().find((u) => u.action === "next")!;
    expect(await c.sendAgain(next.commandId)).toBe(true);
    expect(order()).toBe(2);
    expect(c.getAllUnresolved()).toHaveLength(2);
  });
  it("WITHOUT receipts (older server) an unknown Go can be looked at but never sent again", async () => {
    delete process.env.LIVE_COMMAND_RECEIPTS;
    const c = makeClient(); // no receipts hint
    mode = "drop-response";
    expect(await c.send({ action: "next", maxOrder: 5, clientId: A })).toBe(false);
    expect(order()).toBe(2);
    expect(c.getUnresolved()!.idempotent).toBe(false);
    mode = "ok";
    expect(await c.sendAgain()).toBe(false); // refused locally: a repeat could advance a second time
    expect(order()).toBe(2);
  });
  it("a duplicate delivery of one command (the network repeats a packet) advances the show once", async () => {
    const body = { action: "skipCue", reason: "Running late", clientId: A, commandId: "00000000-0000-4000-8000-0000000000aa", requireReceipt: true };
    await Promise.all([PATCH(new Request("http://x/api/live", { method: "PATCH", body: JSON.stringify({ eventId: "event-a", ...body }) })), PATCH(new Request("http://x/api/live", { method: "PATCH", body: JSON.stringify({ eventId: "event-a", ...body }) }))]);
    expect(order()).toBe(3);
  });
});
