import { describe, expect, it } from "vitest";
import { restAs, signInForToken } from "./admin.mjs";

// The real-session helpers must stay inside the local stack and must never echo a response (it can hold a token).
const key = (role: string) => `h.${Buffer.from(JSON.stringify({ iss: "supabase-demo", role })).toString("base64url")}.s`;
const env = { KRAMFLOW_CI_STACK: "kramflow-ci", NEXT_PUBLIC_SUPABASE_URL: "http://127.0.0.1:27321", NEXT_PUBLIC_SUPABASE_ANON_KEY: key("anon"), SUPABASE_SERVICE_ROLE_KEY: key("service_role") };
const reply = (status: number, body: unknown) => (async () => ({ ok: status < 400, status, json: async () => body })) as unknown as typeof fetch;

describe("real-session helpers", () => {
  it("refuse a hosted target before any request", async () => {
    let called = false;
    const spy = (async () => { called = true; return { ok: true, status: 200, json: async () => ({}) }; }) as unknown as typeof fetch;
    const hosted = { ...env, NEXT_PUBLIC_SUPABASE_URL: "https://abc.supabase.co" };
    await expect(signInForToken(hosted, "a@b.test", "pw", spy)).rejects.toThrow(/Refusing/);
    await expect(restAs(hosted, "t", "GET", "events", undefined, spy)).rejects.toThrow(/Refusing/);
    expect(called).toBe(false);
  });
  it("sign-in returns the access token, and a failure never echoes the response", async () => {
    expect(await signInForToken(env, "a@b.test", "pw", reply(200, { access_token: "TOKEN" }))).toBe("TOKEN");
    const err = await signInForToken(env, "a@b.test", "pw", reply(400, { access_token: "LEAK", msg: "secret detail" })).catch((e: Error) => e.message);
    expect(err).toBe("sign-in -> 400");
  });
  it("reads as the user: the user's token is the bearer and the anon key the apikey; with no token the anon key is the bearer (the anonymous role)", async () => {
    const seen: { auth: string; apikey: string }[] = [];
    const spy = (async (_u: string, init: { headers: Record<string, string> }) => { seen.push({ auth: init.headers.Authorization, apikey: init.headers.apikey }); return { ok: true, status: 200, json: async () => [{ id: 1 }] }; }) as unknown as typeof fetch;
    const as = await restAs(env, "USER.JWT", "GET", "program_trash?select=id", undefined, spy);
    await restAs(env, null, "GET", "program_trash?select=id", undefined, spy);
    expect(as.rows).toEqual([{ id: 1 }]);
    expect(seen[0]).toEqual({ auth: "Bearer USER.JWT", apikey: env.NEXT_PUBLIC_SUPABASE_ANON_KEY });
    expect(seen[1].auth).toBe(`Bearer ${env.NEXT_PUBLIC_SUPABASE_ANON_KEY}`);
    expect(seen.every((x) => !x.auth.includes(env.SUPABASE_SERVICE_ROLE_KEY))).toBe(true); // the service key is never used for a user-level read
  });
  it("an error answer yields no rows and the status", async () => {
    expect(await restAs(env, "t", "POST", "program_trash", {}, reply(403, { message: "permission denied" }))).toMatchObject({ status: 403, rows: [] });
  });
});
