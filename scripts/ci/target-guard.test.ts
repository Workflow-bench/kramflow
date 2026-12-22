import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { accountId, createAccount, deleteFixtureEvent, eventOwner } from "./admin.mjs";
import { assertLocalTarget, CI_API_PORT } from "./target-guard.mjs";

// No request in this file ever leaves the machine: fetch is replaced, in-process or by a preload in the child process.
const b64 = (o: object) => Buffer.from(JSON.stringify(o)).toString("base64url");
const key = (claims: object) => `${b64({ alg: "HS256" })}.${b64(claims)}.sig`;
const ANON = key({ iss: "supabase-demo", role: "anon" });
const SERVICE = key({ iss: "supabase-demo", role: "service_role" });
const local = { KRAMFLOW_CI_STACK: "kramflow-ci", NEXT_PUBLIC_SUPABASE_URL: "http://127.0.0.1:27321", NEXT_PUBLIC_SUPABASE_ANON_KEY: ANON, SUPABASE_SERVICE_ROLE_KEY: SERVICE };
const ID = "11111111-1111-4111-8111-111111111111";

const bad: [string, Record<string, string | undefined>][] = [
  ["a hosted URL", { ...local, NEXT_PUBLIC_SUPABASE_URL: "https://abcdefgh.supabase.co" }],
  ["a hosted URL even when a caller claims to be local", { ...local, NEXT_PUBLIC_SUPABASE_URL: "https://abcdefgh.supabase.co", KRAMFLOW_LOCAL: "1", I_AM_LOCAL: "true", CI: "true" }],
  ["a look-alike host", { ...local, NEXT_PUBLIC_SUPABASE_URL: "http://127.0.0.1.example.com:27321" }],
  ["credentials in the URL that hide the real host", { ...local, NEXT_PUBLIC_SUPABASE_URL: "http://127.0.0.1:27321@abcdefgh.supabase.co" }],
  ["another loopback stack's port", { ...local, NEXT_PUBLIC_SUPABASE_URL: "http://127.0.0.1:54321" }],
  ["https", { ...local, NEXT_PUBLIC_SUPABASE_URL: "https://127.0.0.1:27321" }],
  ["a path", { ...local, NEXT_PUBLIC_SUPABASE_URL: "http://127.0.0.1:27321/proxy" }],
  ["a missing URL", { ...local, NEXT_PUBLIC_SUPABASE_URL: undefined }],
  ["a malformed URL", { ...local, NEXT_PUBLIC_SUPABASE_URL: "127.0.0.1:27321" }],
  ["a missing stack marker", { ...local, KRAMFLOW_CI_STACK: undefined }],
  ["a missing service key", { ...local, SUPABASE_SERVICE_ROLE_KEY: undefined }],
  ["a missing anon key", { ...local, NEXT_PUBLIC_SUPABASE_ANON_KEY: "" }],
  ["a hosted service key", { ...local, SUPABASE_SERVICE_ROLE_KEY: key({ iss: "supabase", ref: "abcdefgh", role: "service_role" }) }],
  ["an opaque key", { ...local, SUPABASE_SERVICE_ROLE_KEY: "sb_secret_x" }],
  ["an anon key used as the service key", { ...local, SUPABASE_SERVICE_ROLE_KEY: ANON }],
];

describe("CI target guard", () => {
  it("accepts the local stack on each loopback name", () => {
    for (const host of ["127.0.0.1", "localhost", "[::1]"]) expect(assertLocalTarget({ ...local, NEXT_PUBLIC_SUPABASE_URL: `http://${host}:27321` }).url).toBe(`http://${host}:27321`);
  });

  it.each(bad)("refuses %s with zero requests from every admin helper", async (_name, env) => {
    const spy = vi.fn();
    const f = spy as unknown as typeof fetch;
    await expect(createAccount(env, { email: "a@kramflow.test", password: "x" }, f)).rejects.toThrow("Refusing");
    await expect(accountId(env, "a@kramflow.test", f)).rejects.toThrow("Refusing");
    await expect(eventOwner(env, ID, f)).rejects.toThrow("Refusing");
    await expect(deleteFixtureEvent(env, ID, ID, f)).rejects.toThrow("Refusing");
    expect(spy).not.toHaveBeenCalled();
  });

  it("never puts a key into the refusal message", () => {
    const secret = key({ iss: "supabase", ref: "abcdefgh", role: "service_role" });
    expect(() => assertLocalTarget({ ...local, SUPABASE_SERVICE_ROLE_KEY: secret })).toThrow(expect.objectContaining({ message: expect.not.stringContaining(secret) }));
  });

  it("deletes only by exact id and owner, and refuses anything that is not an id", async () => {
    const urls: string[] = [];
    const f = (async (u: string) => { urls.push(u); return new Response("[]", { status: 200 }); }) as unknown as typeof fetch;
    await deleteFixtureEvent(local, ID, ID, f);
    expect(urls).toEqual([`http://127.0.0.1:27321/rest/v1/events?id=eq.${ID}&owner_id=eq.${ID}`]);
    await expect(deleteFixtureEvent(local, "neq.0", ID, f)).rejects.toThrow("not an id");
    expect(urls).toHaveLength(1);
  });
});

// The real scripts and the Playwright config, run as processes against a hosted-looking target. A preload replaces fetch,
// records every call and never touches the network.
describe("hosted target, whole processes", () => {
  const root = path.resolve(__dirname, "../..");
  function run(args: string[], env: Record<string, string>) {
    const dir = mkdtempSync(path.join(tmpdir(), "guard-"));
    const log = path.join(dir, "requests.log");
    const preload = path.join(dir, "no-network.mjs");
    writeFileSync(preload, `import { appendFileSync } from "node:fs";\nglobalThis.fetch = async (u) => { appendFileSync(${JSON.stringify(log)}, String(u) + "\\n"); return new Response(JSON.stringify({ users: [], id: "${ID}" }), { status: 200 }); };\n`);
    const r = spawnSync(process.execPath, ["--import", preload, ...args], { cwd: dir, env: { PATH: process.env.PATH ?? "", ...env } as unknown as NodeJS.ProcessEnv, encoding: "utf8" });
    const requests = existsSync(log) ? readFileSync(log, "utf8").trim().split("\n") : [];
    rmSync(dir, { recursive: true, force: true });
    return { status: r.status, output: r.stdout + r.stderr, requests };
  }
  const hosted = { NEXT_PUBLIC_SUPABASE_URL: "https://hosted.example.invalid", NEXT_PUBLIC_SUPABASE_ANON_KEY: "a.b.c", SUPABASE_SERVICE_ROLE_KEY: "a.b.c", KRAMFLOW_CI_STACK: "kramflow-ci", KRAMFLOW_CI_ENV_FILE: "out.env" };

  for (const script of ["scripts/provision-test-account.mjs", "scripts/ci/provision-ci-account.mjs"]) {
    it(`${script} stops before any request`, () => {
      const r = run([path.join(root, script), "--reset-password"], hosted);
      expect(r.requests).toEqual([]);
      expect(r.status).not.toBe(0);
      expect(r.output).toContain("Refusing");
    });
  }
  it("the Playwright config refuses to load, so no server or test starts", async () => {
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", hosted.NEXT_PUBLIC_SUPABASE_URL);
    vi.stubEnv("KRAMFLOW_CI_STACK", "kramflow-ci");
    await expect(import("../../playwright.config")).rejects.toThrow("Refusing");
    vi.unstubAllEnvs();
  });
});

describe("local stack ports", () => {
  const config = readFileSync(path.resolve(__dirname, "../../ci/supabase/config.toml"), "utf8");
  const ports = [...config.matchAll(/^(?:shadow_)?port = (\d+)$/gm)].map((m) => Number(m[1]));
  it("sit below the Linux ephemeral range (32768-60999), where an outgoing connection can take a port before the stack binds it", () => {
    expect(ports.length).toBeGreaterThanOrEqual(3);
    for (const p of ports) expect(p).toBeLessThan(32768);
  });
  it("include the one API port the guard accepts", () => {
    expect(config).toMatch(new RegExp(`\\[api\\][^\\[]*^port = ${CI_API_PORT}$`, "m"));
  });
});
