import { beforeEach, describe, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));

let role: "viewer" | "editor" | "owner";
let rows: Record<string, unknown>[];
const logged: string[] = [];
const queries: string[] = [];
vi.mock("@/lib/server/require-event-access", () => ({ requireEventAccess: async (e: string) => ({ userId: "u1", eventId: e, role }) }));
vi.mock("@/lib/server/activity-log", () => ({ logActivityAs: async (_s: unknown, _e: string, _u: string, a: string, d: string) => void logged.push(`${a}:${d}`) }));
vi.mock("@/lib/supabase/server", () => ({
  supabaseAdmin: () => ({
    from: (t: string) => {
      const q: Record<string, unknown> = {};
      for (const m of ["select", "eq", "order"]) q[m] = () => q;
      q.limit = (n: number) => (queries.push(`limit:${n}`), q);
      q.gte = (_c: string, v: string) => (queries.push(`gte:${v}`), q);
      q.lte = (_c: string, v: string) => (queries.push(`lte:${v}`), q);
      q.then = (res: (v: unknown) => void) => res({ data: t === "activity_log" ? rows : [], error: null });
      return q;
    },
  }),
}));
const { GET } = await import("./route");
const call = (qs = "") => GET(new Request(`http://x/api/events/e1/audit${qs}`), { params: Promise.resolve({ eventId: "e1" }) });
const TOKEN = "kf_live_" + "Z".repeat(40);

beforeEach(() => {
  role = "owner";
  rows = [
    { created_at: "2026-10-26T10:00:00Z", action: "integrationCreate", detail: `Created ${TOKEN}`, actor_name: "Pat", actor_user_id: "u1" },
    { created_at: "2026-10-26T09:00:00Z", action: "programCreate", detail: '=HYPERLINK("http://evil")', actor_name: "Sam", actor_user_id: "u2" },
  ];
  logged.length = 0;
  queries.length = 0;
});

describe("GET /audit", () => {
  it("only the owner can export it; editors and viewers get 403 and nothing is read or logged", async () => {
    for (const r of ["editor", "viewer"] as const) {
      role = r;
      expect((await call()).status).toBe(403);
    }
    expect(queries).toEqual([]);
    expect(logged).toEqual([]);
  });
  it("JSON: redacted, counted, bounded to the cap + 1 read, and the export itself is audited", async () => {
    const res = await call();
    const text = await res.text();
    expect(text).not.toContain(TOKEN);
    const body = JSON.parse(text);
    expect(body).toMatchObject({ schema: 1, eventId: "e1", count: 2, truncated: false });
    expect(res.headers.get("x-kramflow-export-rows")).toBe("2");
    expect(queries).toContain("limit:5001");
    expect(logged).toEqual(["auditExport:Exported 2 audit entries as JSON"]);
  });
  it("CSV: redacted, formula-safe, attachment, never cached", async () => {
    const res = await call("?format=csv");
    const text = await res.text();
    expect(res.headers.get("content-type")).toContain("text/csv");
    expect(res.headers.get("content-disposition")).toContain("audit.csv");
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(text).not.toContain(TOKEN);
    expect(text).toContain("kf_live_[redacted]");
    expect(text).toContain(`"'=HYPERLINK(""http://evil"")"`);
  });
  it("a range is applied; a bad range or format is a 400 and logs nothing", async () => {
    await call("?from=2026-10-01&to=2026-10-31");
    expect(queries.some((q) => q.startsWith("gte:2026-10-01"))).toBe(true);
    expect(queries.some((q) => q.startsWith("lte:2026-10-31"))).toBe(true);
    logged.length = 0;
    expect((await call("?from=yesterday")).status).toBe(400);
    expect((await call("?format=pdf")).status).toBe(400);
    expect(logged).toEqual([]);
  });
  it("more rows than the cap is reported as truncated, not silently cut", async () => {
    rows = Array.from({ length: 5001 }, (_, i) => ({ created_at: `2026-10-26T10:${String(i % 60).padStart(2, "0")}:00Z`, action: "a", detail: "d", actor_name: "n", actor_user_id: "u" }));
    const res = await call();
    expect(res.headers.get("x-kramflow-export-truncated")).toBe("true");
    expect((await res.json()).count).toBe(5000);
  });
});
