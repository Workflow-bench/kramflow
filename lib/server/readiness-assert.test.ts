import { describe, expect, it } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { writeAssertion } from "./readiness-assert";

const args = { eventId: "e", requirementId: "r", requirementVersion: 1, assignments: {}, rosterSize: null, mediaId: null, mediaVersion: null, row: { id: "a" } };
const client = (res: { data?: unknown; error?: { code?: string; message?: string } | null }) => ({ rpc: async () => ({ data: res.data ?? null, error: res.error ?? null }) }) as unknown as SupabaseClient;

describe("writeAssertion maps the atomic function's answers", () => {
  it("applied / duplicate / conflict from the function's own status", async () => {
    expect(await writeAssertion(client({ data: { status: "applied", row: { id: "a" } } }), args)).toEqual({ kind: "applied", row: { id: "a" } });
    expect(await writeAssertion(client({ data: { status: "duplicate" } }), args)).toEqual({ kind: "duplicate" });
    expect(await writeAssertion(client({ data: { status: "conflict" } }), args)).toEqual({ kind: "conflict" });
  });
  it("a unique violation (the same statement id in flight twice) is a replay, not a failure", async () => {
    expect(await writeAssertion(client({ error: { code: "23505", message: "duplicate key value violates unique constraint" } }), args)).toEqual({ kind: "duplicate" });
  });
  it("a missing function is 'unavailable'; any other error is a failure, never a success", async () => {
    expect(await writeAssertion(client({ error: { code: "42883" } }), args)).toEqual({ kind: "unavailable" });
    expect(await writeAssertion(client({ error: { code: "PGRST202" } }), args)).toEqual({ kind: "unavailable" });
    expect(await writeAssertion(client({ error: { code: "XX000" } }), args)).toEqual({ kind: "error" });
    expect(await writeAssertion(client({ data: { status: "weird" } }), args)).toEqual({ kind: "error" });
    expect(await writeAssertion(client({ data: null }), args)).toEqual({ kind: "error" });
  });
});
