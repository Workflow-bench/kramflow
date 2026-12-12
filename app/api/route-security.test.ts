import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

// Inventory KF-292: a source-level inventory of every API route's authorization, so a new route cannot ship without
// authenticating or without being listed here ON PURPOSE. This reads source; it proves each handler asks for access, not
// that the access check is right (those are tested per route, and nothing here exercises a real database or session).
const root = path.resolve(__dirname);
function routes(dir: string): string[] {
  return readdirSync(dir).flatMap((n) => {
    const p = path.join(dir, n);
    return statSync(p).isDirectory() ? routes(p) : n === "route.ts" ? [p] : [];
  });
}
const files = routes(root).map((p) => ({ rel: path.relative(root, p).replace(/\\/g, "/"), src: readFileSync(p, "utf8") }));

const AUTH_MARKERS = ["requireEventAccess(", "requireCapability(", "authorizeLiveObserver(", "authorizeLiveCommand(", "requireAuthUser(", "verifyDisplayAccess(", "verifySessionAccess(", "requireIntegrationCredential", "requireBroadcastDisplayAccess", "requireBroadcast", "runLiveAction(", "resolveShareLink", "auth.getUser", "loadContext("];

// Public on purpose. Each says why.
const PUBLIC_ROUTES: Record<string, string> = {
  "ai/status/route.ts": "Reports only whether AI is configured; no event data, no provider call.",
  "auth/login/route.ts": "The sign-in endpoint itself.",
  "auth/logout/route.ts": "Ends the caller's own session.",
  "auth/resend/route.ts": "Password/confirmation email request; rate limited, answers identically for unknown accounts.",
  "auth/reset/route.ts": "Password reset request; answers identically for unknown accounts.",
  "auth/signup/route.ts": "Account creation.",
  "freshness/[token]/route.ts": "Public answer behind a printed QR: authorized solely by an HMAC-signed token naming one event and version; returns current/newer/unknown and a version number only, never cached.",
  "events/[eventId]/connectors/[id]/webhook/route.ts": "Inbound connector events: authorized solely by an HMAC signature (verifySignature) against that connector's own secret, with a freshness window; fails closed, no session.",
  "control/pair/redeem/route.ts": "Local-adapter pairing: authorized solely by a one-time six-digit code (hashed, expires in 10 minutes, single use) shown to an integrations.manage holder; attempts are reserved atomically before lookup and capped; it issues NO credential and has no live effect.",
  "display-engine/time/route.ts": "Returns the server clock only.",
  "observability/report/route.ts": "Client error/telemetry sink; accepts a bounded report and returns nothing about any event.",
};

// Event routes whose MUTATIONS are deliberately open to any member (viewer), with the reason.
const VIEWER_MUTATIONS: Record<string, string> = {
  "ai/readiness-review/route.ts": "A read-only analysis that uses POST for its body: it returns a review, writes nothing, is rate limited, and sends no contact details to the provider.",
  "ai/session-report/route.ts": "A read-only analysis that uses POST for its body: it returns a summary of figures computed from actuals, writes nothing, and is rate limited.",
  "events/[eventId]/issues/[issueId]/acknowledge/route.ts": "A member acknowledges THEIR OWN receipt of an issued version; it grants nothing and changes nothing about the show.",
};

const handlersOf = (src: string) => src.split(/export async function /).slice(1).map((chunk) => ({ name: chunk.slice(0, chunk.indexOf("(")), body: chunk }));

describe("API route authorization inventory", () => {
  it("finds the routes (a guard against this test silently scanning nothing)", () => {
    expect(files.length).toBeGreaterThan(55);
  });
  it("every route with a handler authenticates, or is on the public list with a reason", () => {
    const missing = files.filter((f) => handlersOf(f.src).length > 0 && !AUTH_MARKERS.some((m) => f.src.includes(m)) && !(f.rel in PUBLIC_ROUTES)).map((f) => f.rel);
    expect(missing).toEqual([]);
  });
  it("loadContext( (the readiness routes' entry) authenticates the member before anything else is read", () => {
    const ctx = readFileSync(path.resolve(__dirname, "../../lib/server/readiness-context.ts"), "utf8");
    const body = ctx.slice(ctx.indexOf("export async function loadContext"));
    expect(body).toMatch(/requireEventAccess\(eventId, "viewer"\)/);
    expect(body.indexOf("requireEventAccess(")).toBeLessThan(body.indexOf("fetchSessions("));
    for (const rel of ["events/[eventId]/readiness/route.ts", "events/[eventId]/readiness/contacts/route.ts", "events/[eventId]/me/route.ts"]) {
      const f = files.find((x) => x.rel === rel)!;
      for (const h of handlersOf(f.src)) expect(h.body.indexOf("loadContext("), `${rel} ${h.name}`).toBeGreaterThan(-1);
    }
  });
  it("the public list contains only routes that exist and really have no auth call (it cannot go stale)", () => {
    for (const rel of Object.keys(PUBLIC_ROUTES)) {
      const f = files.find((x) => x.rel === rel);
      expect(f, rel).toBeDefined();
      expect(AUTH_MARKERS.some((m) => f!.src.includes(m)), rel).toBe(false);
    }
  });
  it("no mutating handler is open to the 'viewer' tier unless listed with a reason", () => {
    const offenders: string[] = [];
    for (const f of files) {
      for (const h of handlersOf(f.src)) {
        if (!["POST", "PATCH", "PUT", "DELETE"].includes(h.name)) continue;
        if (/requireEventAccess\([^)]*"viewer"\)/.test(h.body) && !(f.rel in VIEWER_MUTATIONS)) offenders.push(`${f.rel} ${h.name}`);
      }
    }
    expect(offenders).toEqual([]);
  });
  it("the viewer-mutation list contains only routes that exist", () => {
    for (const rel of Object.keys(VIEWER_MUTATIONS)) expect(files.some((f) => f.rel === rel), rel).toBe(true);
  });
  it("routes that return event data never use the browser's own Supabase session client for the read (they use the checked service client)", () => {
    const offenders = files.filter((f) => /supabaseBrowser\(/.test(f.src)).map((f) => f.rel);
    expect(offenders).toEqual([]);
  });
});
