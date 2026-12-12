import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));
const { canonicalJson, commandPayloadHash, applyWithReceipt, readReceipt, receiptsEnabled, COMMAND_ID } = await import("./live-command-receipts");

describe("command identity", () => {
  it("canonical JSON ignores key order at every depth and drops undefined", () => {
    expect(canonicalJson({ b: 1, a: { d: [3, { y: 1, x: 2 }], c: undefined } })).toBe('{"a":{"d":[3,{"x":2,"y":1}]},"b":1}');
  });
  const base = { eventId: "e1", actor: "user-a", clientId: "op-aaaa1111", action: "next", body: { action: "next", maxOrder: 5, clientId: "op-aaaa1111", commandId: "c1", eventId: "e1", expected: { order: 1, sessionId: "s" } } };
  it("a retry hashes the same whatever order its fields arrive in or which command id it carries", () => {
    const a = commandPayloadHash(base);
    expect(commandPayloadHash({ ...base, body: { expected: { sessionId: "s", order: 1 }, eventId: "e1", maxOrder: 5, action: "next", commandId: "another", clientId: "op-aaaa1111" } })).toBe(a);
    expect(a).toMatch(/^[0-9a-f]{64}$/);
  });
  it("anything that changes what the command does changes the hash: event, actor, device, action or arguments", () => {
    const a = commandPayloadHash(base);
    for (const alt of [
      { ...base, eventId: "e2" }, { ...base, actor: "user-b" }, { ...base, clientId: "op-bbbb2222" }, { ...base, action: "previous" },
      { ...base, body: { ...base.body, maxOrder: 4 } }, { ...base, body: { ...base.body, expected: { order: 2, sessionId: "s" } } },
    ]) expect(commandPayloadHash(alt)).not.toBe(a);
  });
  it("accepts only UUID command ids; the switch is off unless exactly 'on'", () => {
    expect(COMMAND_ID.test("00000000-0000-4000-8000-000000000001")).toBe(true);
    for (const bad of ["", "1", "00000000-0000-4000-8000-00000000000g", "../x"]) expect(COMMAND_ID.test(bad)).toBe(false);
    expect(receiptsEnabled({})).toBe(false);
    expect(receiptsEnabled({ LIVE_COMMAND_RECEIPTS: "true" })).toBe(false);
    expect(receiptsEnabled({ LIVE_COMMAND_RECEIPTS: "on" })).toBe(true);
  });
});

describe("applyWithReceipt maps the database function's answers without inventing any", () => {
  const args = { eventId: "e", commandId: "c", actor: "a", clientId: "op-a", action: "next", payloadHash: "h", expectedVersion: 3, patch: {} };
  const rpc = (data: unknown, error: { code?: string } | null = null) => ({ rpc: async () => ({ data, error }) }) as never;
  it("applied needs a version AND a state; replayed needs a version; anything else is an error", async () => {
    expect(await applyWithReceipt(rpc({ status: "applied", version: 4, state: { version: 4 } }), args)).toEqual({ kind: "applied", version: 4, state: { version: 4 } });
    expect(await applyWithReceipt(rpc({ status: "applied", version: 4 }), args)).toEqual({ kind: "error" });
    expect(await applyWithReceipt(rpc({ status: "replayed", version: 4, state: null }), args)).toEqual({ kind: "replayed", version: 4, state: null });
    for (const bad of [null, {}, { status: "weird" }, { status: "replayed" }, "x"]) expect(await applyWithReceipt(rpc(bad), args)).toEqual({ kind: "error" });
  });
  it("conflict and mismatch pass through; a missing function is 'unavailable', other failures are errors", async () => {
    expect(await applyWithReceipt(rpc({ status: "conflict" }), args)).toEqual({ kind: "conflict" });
    expect(await applyWithReceipt(rpc({ status: "mismatch" }), args)).toEqual({ kind: "mismatch" });
    expect(await applyWithReceipt(rpc(null, { code: "PGRST202" }), args)).toEqual({ kind: "unavailable" });
    expect(await applyWithReceipt(rpc(null, { code: "42883" }), args)).toEqual({ kind: "unavailable" });
    expect(await applyWithReceipt(rpc(null, { code: "XX000" }), args)).toEqual({ kind: "error" });
  });
  it("sends exactly the function's named parameters", async () => {
    const seen: unknown[] = [];
    await applyWithReceipt({ rpc: async (fn: string, p: unknown) => (seen.push([fn, p]), { data: { status: "conflict" }, error: null }) } as never, { ...args, patch: { paused_at: null } });
    expect(seen).toEqual([["apply_live_command", { p_event_id: "e", p_command_id: "c", p_actor: "a", p_client: "op-a", p_action: "next", p_payload_hash: "h", p_expected_version: 3, p_patch: { paused_at: null } }]]);
  });
});

describe("readReceipt", () => {
  const table = (res: { data: unknown; error: { code?: string } | null }) => ({ from: () => ({ select: () => ({ eq: () => ({ eq: () => ({ maybeSingle: async () => res }) }) }) }) }) as never;
  it("is read-only and maps found, none, unavailable and error", async () => {
    const row = { command_id: "c", actor: "a", client_id: "op-a", action: "next", payload_hash: "h", applied_version: 4, created_at: "t" };
    expect(await readReceipt(table({ data: row, error: null }), "e", "c")).toEqual({ kind: "found", receipt: { commandId: "c", actor: "a", clientId: "op-a", action: "next", payloadHash: "h", appliedVersion: 4, at: "t" } });
    expect(await readReceipt(table({ data: null, error: null }), "e", "c")).toEqual({ kind: "none" });
    expect(await readReceipt(table({ data: null, error: { code: "42P01" } }), "e", "c")).toEqual({ kind: "unavailable" });
    expect(await readReceipt(table({ data: null, error: { code: "XX" } }), "e", "c")).toEqual({ kind: "error" });
  });
});

// Static assertions only: they read the migration SOURCE. They are not database proof (see supabase/tests/live_command_receipts.sql, not run).
describe("the prepared migration (source assertions, not database proof)", () => {
  const sql = readFileSync(path.resolve(__dirname, "../../supabase/migrations/20261028090000_live_command_receipts.sql"), "utf8");
  const code = sql.replace(/--.*$/gm, "");
  it("is marked prepared and not applied, and is additive", () => {
    expect(sql).toMatch(/PREPARED, NOT APPLIED/);
    expect(code).not.toMatch(/\bdrop\s+(table|function|column)\b/i);
    expect(code).not.toMatch(/\balter\s+table\s+(?!live_command_receipts)/i);
  });
  it("makes the receipt and the compare-and-swap one transaction with a per-command lock", () => {
    expect(code).toMatch(/primary key \(event_id, command_id\)/);
    expect(code).toMatch(/pg_advisory_xact_lock/);
    expect(code).toMatch(/where event_id = p_event_id and version = p_expected_version/);
    expect(code.indexOf("update live_state")).toBeLessThan(code.indexOf("insert into live_command_receipts"));
    expect(code).toMatch(/'replayed'/);
    expect(code).toMatch(/'mismatch'/);
    expect(code).toMatch(/'conflict'/);
  });
  it("binds identity to actor, device, action and payload hash", () => {
    expect(code).toMatch(/r\.actor = p_actor and r\.client_id is not distinct from p_client and r\.action = p_action and r\.payload_hash = p_payload_hash/);
  });
  it("is not reachable by browser roles", () => {
    expect(code).toMatch(/enable row level security/);
    expect(code).not.toMatch(/create policy/i);
    expect(code).toMatch(/revoke all on live_command_receipts from anon, authenticated/);
    expect(code).toMatch(/revoke all on function apply_live_command\([^)]*\) from public, anon, authenticated/);
    expect(code).toMatch(/grant execute on function apply_live_command\([^)]*\) to service_role/);
    expect(code).toMatch(/security definer/);
    expect(code).toMatch(/set search_path = public/);
  });
  it("the regression script exists, says it was not run, and covers replay, mismatch, conflict and privileges", () => {
    const t = readFileSync(path.resolve(__dirname, "../../supabase/tests/live_command_receipts.sql"), "utf8");
    expect(t).toMatch(/NOT RUN/);
    for (const needle of ["'replayed'", "'mismatch'", "'conflict'", "has_function_privilege", "FAIL replay advanced the show"]) expect(t).toContain(needle);
  });
});
