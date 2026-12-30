import { describe, expect, it } from "vitest";
import { createFixtureLedger } from "./fixture-ledger.mjs";

const b64 = (o: object) => Buffer.from(JSON.stringify(o)).toString("base64url");
const key = (claims: object) => `${b64({ alg: "HS256" })}.${b64(claims)}.sig`;
const env = { KRAMFLOW_CI_STACK: "kramflow-ci", NEXT_PUBLIC_SUPABASE_URL: "http://127.0.0.1:27321", NEXT_PUBLIC_SUPABASE_ANON_KEY: key({ iss: "supabase-demo", role: "anon" }), SUPABASE_SERVICE_ROLE_KEY: key({ iss: "supabase-demo", role: "service_role" }) };
const E1 = "11111111-1111-4111-8111-111111111111";
const E2 = "22222222-2222-4222-8222-222222222222";
const OTHER = "33333333-3333-4333-8333-333333333333";
const OWNER = "44444444-4444-4444-8444-444444444444";
const USER = "55555555-5555-4555-8555-555555555555";

/** A fake server holding events (id -> owner) and accounts; it records every request. `fail` makes matching requests answer 500. */
function fake(opts: { fail?: (method: string, url: string) => boolean } = {}) {
  const events = new Map<string, string>([[E1, OWNER], [E2, OWNER], [OTHER, OWNER]]);
  const accounts = new Set([USER]);
  const calls: string[] = [];
  const fetchImpl = (async (url: string, init: { method: string }) => {
    calls.push(`${init.method} ${url.replace("http://127.0.0.1:27321", "")}`);
    if (opts.fail?.(init.method, url)) return new Response("{}", { status: 500 });
    if (url.includes("/rest/v1/events")) {
      const id = /id=eq\.([0-9a-f-]+)/.exec(url)![1];
      const owner = /owner_id=eq\.([0-9a-f-]+)/.exec(url)![1];
      if (events.get(id) === owner) { events.delete(id); return new Response(JSON.stringify([{ id }]), { status: 200 }); }
      return new Response("[]", { status: 200 });
    }
    if (url.includes("/auth/v1/admin/users/")) {
      const id = url.split("/").pop()!;
      return new Response("{}", { status: accounts.delete(id) ? 200 : 404 });
    }
    return new Response("{}", { status: 404 });
  }) as unknown as typeof fetch;
  return { events, accounts, calls, fetchImpl };
}

describe("fixture ledger: removes only what a test recorded", () => {
  it("deletes recorded events and accounts by exact id and leaves every other row alone", async () => {
    const f = fake();
    const ledger = createFixtureLedger(env, OWNER, f.fetchImpl);
    ledger.recordEvent(E1); ledger.recordEvent(E2); ledger.recordAccount(USER);
    expect(await ledger.cleanup()).toEqual({ events: [E1, E2], accounts: [USER] });
    expect([...f.events.keys()]).toEqual([OTHER]); // never recorded, never touched
    expect(f.calls.every((c) => c.includes(E1) || c.includes(E2) || c.includes(USER))).toBe(true);
    expect(f.calls.some((c) => c.includes(OTHER))).toBe(false);
  });

  it("an empty ledger sends no request at all", async () => {
    const f = fake();
    expect(await createFixtureLedger(env, OWNER, f.fetchImpl).cleanup()).toEqual({ events: [], accounts: [] });
    expect(f.calls).toEqual([]);
  });

  it("a failed removal does not stop the others, and every failure is reported together", async () => {
    const f = fake({ fail: (_m, url) => url.includes(E1) });
    const ledger = createFixtureLedger(env, OWNER, f.fetchImpl);
    ledger.recordEvent(E1); ledger.recordEvent(E2); ledger.recordAccount(USER);
    await expect(ledger.cleanup()).rejects.toThrow(new RegExp(`event ${E1}`));
    expect(f.events.has(E2)).toBe(false); // still removed after E1 failed
    expect(f.accounts.has(USER)).toBe(false);
    expect(f.events.has(E1)).toBe(true); // the failure is visible, not swallowed
  });

  it("a recorded event that is already gone, or belongs to someone else, is reported and nothing else is deleted", async () => {
    const f = fake();
    const ledger = createFixtureLedger(env, OWNER, f.fetchImpl);
    ledger.recordEvent(E1, "99999999-9999-4999-8999-999999999999"); // wrong owner: the owner filter matches nothing
    await expect(ledger.cleanup()).rejects.toThrow(/not found for its owner/);
    expect(f.events.has(E1)).toBe(true);
  });

  it("running cleanup twice is a no-op the second time (afterEach after a failing test cannot double-delete)", async () => {
    const f = fake();
    const ledger = createFixtureLedger(env, OWNER, f.fetchImpl);
    ledger.recordEvent(E1);
    await ledger.cleanup();
    const before = f.calls.length;
    expect(await ledger.cleanup()).toEqual({ events: [], accounts: [] });
    expect(f.calls.length).toBe(before);
    expect(ledger.pending()).toEqual({ events: 0, accounts: 0 });
  });

  it("every request goes through the local-target guard: a hosted URL sends nothing", async () => {
    const f = fake();
    const ledger = createFixtureLedger({ ...env, NEXT_PUBLIC_SUPABASE_URL: "https://abcdefgh.supabase.co" }, OWNER, f.fetchImpl);
    ledger.recordEvent(E1);
    await expect(ledger.cleanup()).rejects.toThrow();
    expect(f.calls).toEqual([]);
  });
});
