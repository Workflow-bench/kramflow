import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

// KF-327/328/329: what the model may read, who may ask, and what it can never do. These are source-level guards over the
// real files (a new AI route or a new import has to pass them), not a claim about a provider: no model was called.
const root = process.cwd();
const read = (p: string) => readFileSync(join(root, p), "utf8");
const walk = (d: string): string[] => readdirSync(join(root, d)).flatMap((n) => { const p = `${d}/${n}`; return statSync(join(root, p)).isDirectory() ? walk(p) : [p]; });
const aiRoutes = walk("app/api/ai").filter((p) => p.endsWith("route.ts"));
const aiModules = [...walk("lib/ai").filter((p) => !p.endsWith(".test.ts")), "lib/server/ai.ts", "lib/server/ai-guard.ts"];

// The minimum role each route demands, stated once. A route not listed here fails the audit until someone decides.
const ROLE: Record<string, "viewer" | "editor" | "owner" | "none"> = {
  "app/api/ai/alert-draft/route.ts": "owner",
  "app/api/ai/brief-extract/route.ts": "editor", // KF-330: proposes event facts for review; writes nothing
  "app/api/ai/cue-sheet-import/route.ts": "editor",
  "app/api/ai/cue-sheet-import/commit/route.ts": "editor", // via handleReviewedSheetCommit
  "app/api/ai/readiness-review/route.ts": "viewer",
  "app/api/ai/session-report/route.ts": "viewer",
  "app/api/ai/sheet-mapping/route.ts": "editor", // KF-331: proposes column mappings only; imports nothing
  "app/api/ai/status/route.ts": "none", // reports configured yes/no only
};

describe("AI is a reviewed assistant (KF-327)", () => {
  it("every AI route is accounted for", () => {
    expect(aiRoutes.sort()).toEqual(Object.keys(ROLE).sort());
  });
  it("the model call carries no tools: it can only return structured text that a person then reviews", () => {
    const src = read("lib/server/ai.ts");
    expect(src).not.toMatch(/\btools\s*:/);
    expect(src).not.toMatch(/tool_choice|tool_use|mcp_servers/);
  });
  it("the only AI route that writes is the commit route, and it takes the person's reviewed rows from the request", () => {
    for (const p of aiRoutes) {
      const src = read(p);
      const writes = /\.(insert|update|upsert|delete|rpc)\(/.test(src);
      expect(writes, p).toBe(false);
    }
    expect(read("app/api/ai/cue-sheet-import/commit/route.ts")).toContain("handleReviewedSheetCommit");
  });
  it("the import panel says it can be wrong and writes only from an explicit save of the rows the person kept", () => {
    const src = read("components/forms/ai-import-panel.tsx");
    expect(src).toMatch(/AI can misread a document/);
    expect(src).toMatch(/only ever starts from the button/);
  });
});

describe("AI permissions and source boundaries (KF-328)", () => {
  it.each(Object.entries(ROLE).filter(([, r]) => r !== "none"))("%s checks %s access before anything else it does", (p, role) => {
    const src = read(p);
    if (p.endsWith("commit/route.ts")) {
      const shared = read("lib/server/reviewed-sheet-commit.ts");
      expect(shared).toContain(`"${role}"`);
      return;
    }
    const at = src.indexOf("requireEventAccess(");
    expect(at, p).toBeGreaterThan(-1);
    expect(src.slice(at, at + 200)).toContain(`"${role}"`);
    // access precedes the rate-limit reservation and the model call
    expect(src.indexOf("guardAi(")).toBeGreaterThan(at);
    expect(src.indexOf("runStructured(")).toBeGreaterThan(src.indexOf("guardAi("));
  });
  it("the status route reveals only whether AI is configured", () => {
    const src = read("app/api/ai/status/route.ts");
    expect(src).not.toMatch(/ANTHROPIC_API_KEY\)?\s*[^?]*\bjson\(\{[^}]*key/i);
    expect(src).toMatch(/isAiConfigured|configured/);
  });
  it("what a model is told is built from named fields; presenter contacts are never among them", () => {
    for (const p of ["lib/ai/readiness-review.ts", "lib/ai/session-report.ts", "lib/ai/alert-draft.ts", "lib/ai/cue-sheet-import.ts"]) {
      expect(read(p), p).not.toMatch(/presenter_contact\s*:\s*r\b|presenterContact\s*:\s*[a-z]+\.presenterContact/);
    }
    const route = read("app/api/ai/readiness-review/route.ts");
    expect(route).toContain("has_presenter_contact: Boolean(r.presenter_contact)");
    expect(route).not.toMatch(/presenter_contact:\s*r\.presenter_contact/);
  });
  it("the review route reads rows scoped to the caller's own event, not an id from the body", () => {
    const route = read("app/api/ai/readiness-review/route.ts");
    expect(route.match(/\.eq\("event_id", auth\.eventId\)/g)?.length).toBeGreaterThanOrEqual(2);
  });
  it("no AI module reads operator-private show state: live runs, command receipts, access links, readiness statements", () => {
    for (const p of [...aiModules, ...aiRoutes]) {
      const src = read(p);
      expect(src, p).not.toMatch(/live_state|live_runs|command_receipts|share_links|show_assertions|readiness_/);
    }
  });
});

describe("AI is outside live command authority (KF-329)", () => {
  const FORBIDDEN = /live-command|live-controls|live\/(next|hold|start|resume)|readiness-commands|machine-actions|sendBroadcast|broadcast|nodemailer|email|sms|twilio|share-link/i;
  it("no AI module or route imports a live command, readiness command, device action, message sender or link issuer", () => {
    for (const p of [...aiModules, ...aiRoutes]) {
      const imports = read(p).split("\n").filter((l) => /^\s*(import|export .* from)/.test(l)).join("\n");
      expect(imports, p).not.toMatch(FORBIDDEN);
    }
  });
  it("the alert draft route returns a draft only: nothing is sent or stored", () => {
    const src = read("app/api/ai/alert-draft/route.ts");
    expect(src).toMatch(/Nothing\s*(\/\/)?\s*is sent or stored here/);
    expect(src).not.toMatch(/alerts?["'`]\)?\s*\.insert|\.from\("alerts"\)/);
  });
  it("live and device command paths do not import any AI module", () => {
    const live = [...walk("app/api/live"), ...walk("lib/domain"), "lib/live-command-client.ts", "lib/server/readiness-commands.ts"].filter((p) => p.endsWith(".ts") && !p.endsWith(".test.ts"));
    for (const p of live) {
      const imports = read(p).split("\n").filter((l) => /^\s*import/.test(l)).join("\n");
      expect(imports, p).not.toMatch(/@\/lib\/ai\/|@\/lib\/server\/ai/);
    }
  });
});
