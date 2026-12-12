import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));
import { backoffSeconds, enqueue, MAX_ATTEMPTS, nextState } from "./outbox";

const client = (res: { error: { code?: string; message?: string } | null }) => ({ from: () => ({ insert: async () => res }) }) as never;

describe("outbox (the queue and its rules; no sender is connected)", () => {
  it("queues a row; a duplicate key is recognised; no table is 'not enabled'; any other error is 'not queued' (never thrown into the caller)", async () => {
    expect(await enqueue(client({ error: null }), { eventId: "e", kind: "email", payload: {} })).toEqual({ enabled: true, queued: true, duplicate: false });
    expect(await enqueue(client({ error: { code: "23505" } }), { eventId: "e", kind: "email", payload: {}, dedupeKey: "k" })).toEqual({ enabled: true, queued: false, duplicate: true });
    expect(await enqueue(client({ error: { code: "42P01", message: "relation outbox does not exist" } }), { eventId: "e", kind: "email", payload: {} })).toEqual({ enabled: false });
    expect(await enqueue(client({ error: { code: "57014" } }), { eventId: "e", kind: "email", payload: {} })).toEqual({ enabled: true, queued: false, duplicate: false });
    const throwing = { from: () => ({ insert: async () => { throw new Error("boom"); } }) } as never;
    expect(await enqueue(throwing, { eventId: "e", kind: "email", payload: {} })).toEqual({ enabled: true, queued: false, duplicate: false });
  });
  it("backoff doubles from 5 s and is capped at 15 minutes", () => {
    expect([1, 2, 3, 4].map(backoffSeconds)).toEqual([5, 10, 20, 40]);
    expect(backoffSeconds(30)).toBe(900);
  });
  it("a failure retries later; a permanent failure or the last attempt is DEAD (kept and visible), a success is sent", () => {
    const t = 1_000_000;
    expect(nextState(0, { ok: false, permanent: false, error: "timeout" }, t)).toMatchObject({ status: "failed", attempts: 1, nextAttemptAt: t + 5000 });
    expect(nextState(2, { ok: false, permanent: true, error: "bad address" }, t)).toMatchObject({ status: "dead", nextAttemptAt: null });
    expect(nextState(MAX_ATTEMPTS - 1, { ok: false, permanent: false, error: "timeout" }, t).status).toBe("dead");
    expect(nextState(3, { ok: true }, t)).toMatchObject({ status: "sent", lastError: null });
  });
});

// SOURCE-LEVEL: the live command path cannot wait on a slow service because it does not call one.
describe("the Go path does not reach slow services (source audit)", () => {
  const src = readFileSync(path.resolve(__dirname, "live-action.ts"), "utf8");
  const imports = [...src.matchAll(/^import .* from "([^"]+)";/gm)].map((m) => m[1]);
  it("imports no email, AI, ERP, rental or outbound-HTTP module", () => {
    const banned = imports.filter((i) => /email|@\/lib\/ai|ai-guard|integration|resend|nodemailer|twilio|erp|rental/i.test(i));
    expect(banned).toEqual([]);
  });
  it("makes no outbound network call of its own", () => {
    expect(src).not.toMatch(/\bfetch\(/);
    expect(src).not.toMatch(/https?:\/\//);
  });
  it("its only waits on optional work are bounded: the execution record has a small wait and is kept alive past the response", () => {
    expect(src).toMatch(/EXECUTION_WAIT_MS = 250/);
    expect(src).toMatch(/after\(\(\) => writing\)/);
  });
});
