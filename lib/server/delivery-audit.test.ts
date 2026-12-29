import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

// Inventory KF-287: where data leaves the server, and what in the browser could keep it. SOURCE-LEVEL checks: they show the
// code paths that exist and that none of them carries a presenter contact; they do not prove what a real database,
// realtime server or role does (the contact is only removed from realtime payloads once the prepared migration is applied).
const root = path.resolve(__dirname, "../..");
function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((n) => {
    if (n === "node_modules" || n === ".next" || n.startsWith(".")) return [];
    const p = path.join(dir, n);
    return statSync(p).isDirectory() ? walk(p) : /\.(ts|tsx)$/.test(n) && !/\.test\./.test(n) ? [p] : [];
  });
}
const src = (rel: string) => readFileSync(path.join(root, rel), "utf8");
const all = ["app", "components", "lib"].flatMap((d) => walk(path.join(root, d))).map((p) => ({ rel: path.relative(root, p).replace(/\\/g, "/"), text: readFileSync(p, "utf8") }));

// A line or file "writes browser storage" however the object is reached: bare, window./globalThis./self., optional chaining, bracket access, .call, or an alias taken from window/globalThis.
// (An earlier pattern matched only `localStorage.setItem` and so missed `globalThis.localStorage?.setItem`.)
const STORE = String.raw`(?:(?:globalThis|window|self)\s*\??\.\s*)?(?:local|session)Storage`;
const DIRECT = new RegExp(`${STORE}\\s*(?:\\?\\.|\\.)\\s*setItem|${STORE}\\s*\\??\\.?\\s*\\[\\s*["'\`]setItem["'\`]\\s*\\]|setItem\\s*\\.\\s*call\\s*\\(\\s*${STORE}`);
const ALIAS = /(?:(?:globalThis|window|self)\s*\??\.\s*(?:local|session)Storage\b)|(?:(?:=|return|\?|:)\s*(?:local|session)Storage\b(?!\s*[.?\[]))/;
export const writesBrowserStorage = (text: string): boolean => DIRECT.test(text) || (ALIAS.test(text) && /\??\.\s*setItem\s*\(/.test(text));

describe("offline caches", () => {
  it("there is no service worker, Cache API or IndexedDB anywhere in the app source", () => {
    const hits = all.filter((f) => /serviceWorker\.register|navigator\.serviceWorker|caches\.open|indexedDB\.open/.test(f.text)).map((f) => f.rel);
    expect(hits).toEqual([]);
  });
  it("what IS kept in browser storage is a small, listed set that holds no plan content or contact", () => {
    const writers = all.filter((f) => writesBrowserStorage(f.text) && !f.rel.startsWith("app/(catalog)/")).map((f) => f.rel).sort();
    expect(writers).toEqual([
      "app/e/[eventId]/operator/cue-sheet/page.tsx", // viewed session id, collapsed-section ids
      "components/dashboard/getting-started-checklist.tsx", // a dismissed flag
      "lib/readiness-cache.ts", // offline copies (essentials text + file references; the person's OWN call answer): per signed-in identity and event, offered only when the server could not be reached, removed on sign-out, identity change, refusal and after 3 days
      "components/rehearsal/persisted-run.ts", // the rehearsal's live POSITION (no cues)
      "lib/auth/discard-notice.ts", // KF-17: ONE boolean in sessionStorage (this tab only) so the warning that a confirmed sign-out could not remove all local work is still shown on the page the person lands on; no account, text or count
      "lib/private-drafts.ts", // typed-but-unsent record drafts: per signed-in identity, event and kind; only while the server has just shown the person may use the kind; kept for their own account (never shown to another), removed when the person discards on a confirmed sign-out, on refusal, and by the owner's own expiry; the old event-only key is deleted, never reassigned (R1 F6, KF-17)
      "lib/readiness-time.ts", // one number: the chosen upcoming-needs window (a display convenience; found by the R1 detector, reviewed: no plan content, no person)
      "lib/use-plan-view.ts", // column layout and density for one event (a display convenience; found by the R1 detector, reviewed: no cue, contact or person)
      "lib/client-id.ts", // this tab's device id
      "lib/display-engine/store.tsx", // hold/timer/broadcast drafts the person typed
      "lib/display-engine/use-fullscreen.ts",
      "lib/use-operator-column-layout.ts",
    ].sort());
    // Judge the lines that WRITE, not the whole file (the cue-sheet page legitimately mentions contacts elsewhere).
    for (const f of all.filter((x) => writers.includes(x.rel))) {
      const lines = f.text.split("\n").filter((l) => writesBrowserStorage(l));
      for (const l of lines) expect(l, f.rel).not.toMatch(/contact|presenter|programs|items/i);
    }
    // The readiness offline copies hold only what is written into them here: no contacts, no cues, and they expire.
    const readinessUse = src("lib/use-readiness.ts");
    expect(readinessUse).toMatch(/essentials: snap\.essentials/);
    expect(readinessUse).not.toMatch(/phone|email|person_contacts|presenter/i);
    expect(readinessUse).not.toMatch(/localStorage/); // storage lives in one place
    expect(src("components/readiness/my-call.tsx")).not.toMatch(/localStorage/);
    const store = src("lib/readiness-cache.ts");
    expect(store).toMatch(/CACHE_MAX_AGE_MS/);
    expect(store).toMatch(/getSessionUserId\(\)/); // keyed by the signed-in identity
    expect(store).toMatch(/subscribeSessionUserId/); // purged when it changes
  });
});

describe("browser reads", () => {
  it("no browser code reads programs, program_contacts or sessions through its own Supabase session", () => {
    const offenders = all.filter((f) => !f.rel.startsWith("app/api/") && !f.rel.startsWith("lib/server/") && /supabaseBrowser\(\)[\s\S]{0,400}\.from\(["'](programs|program_contacts|sessions|partitions)["']\)/.test(f.text)).map((f) => f.rel);
    expect(offenders).toEqual([]);
  });
  it("the shared plan store reads the ROLE-SCOPED server route, and ignores realtime payloads (they only trigger a re-read)", () => {
    const s = src("lib/use-sessions.ts");
    expect(s).toContain("/api/events/");
    expect(s).toContain("/plan");
    expect(s).not.toMatch(/from "@\/lib\/data\/sessions"/); // it no longer imports the direct-read mapper
    const handlers = s.match(/\.on\("postgres_changes",[^\n]*\}, \(\) => hydrate\(inst\)\)/g) ?? [];
    expect(handlers.length).toBeGreaterThanOrEqual(4); // sessions, programs, partitions, auditoriums: none reads its payload
  });
  it("the server read has one default: no contact", () => {
    const s = src("lib/data/sessions.ts");
    expect(s).toContain('opts.contacts ?? "omit"');
  });
});

describe("the prepared migration closes the realtime/direct-read path (source assertion, NOT database proof)", () => {
  const sql = readFileSync(path.join(root, "supabase/migrations/20261029090000_planning_foundation.sql"), "utf8").replace(/--.*$/gm, "");
  it("a trigger moves the contact off every programs row on insert or update, and the existing values are moved and cleared", () => {
    expect(sql).toMatch(/create trigger programs_move_contact_trg\s+before insert or update of presenter_contact on programs/);
    expect(sql).toMatch(/new\.presenter_contact := null/);
    expect(sql).toMatch(/update programs set presenter_contact = null where presenter_contact is not null/);
  });
  it("the restricted table is readable by editors and owners only, and not writable by browser roles", () => {
    expect(sql).toMatch(/create policy "editors read program_contacts" on program_contacts for select to authenticated using \(has_event_edit_access\(event_id\)\)/);
    expect(sql).toMatch(/revoke all on program_contacts from anon/);
    expect(sql).toMatch(/revoke insert, update, delete on program_contacts from authenticated/);
    expect(sql).not.toMatch(/create policy[^;]*program_contacts[^;]*for (insert|update|delete|all)/);
  });
  it("viewers are not editors: the edit-access function requires an accepted editor row", () => {
    const fn = sql.slice(sql.indexOf("create or replace function has_event_edit_access"), sql.indexOf("$$;", sql.indexOf("create or replace function has_event_edit_access")));
    expect(fn).toMatch(/c\.role = 'editor' and c\.status = 'accepted'/);
  });
});

describe("storage-writer detection (R1 F6)", () => {
  it("sees every way of reaching setItem that the old pattern missed", () => {
    for (const code of ["localStorage.setItem('a','b')", "globalThis.localStorage?.setItem(k, v)", "window.sessionStorage?.setItem(k, v)", "self.localStorage . setItem(k, v)", "globalThis.localStorage?.['setItem'](k, v)", "localStorage['setItem'](k, v)", "Storage.prototype.setItem.call(window.localStorage, k, v)", "const ls = globalThis.localStorage;\nls?.setItem(k, v);", "const s = () => window.localStorage;\ns().setItem(k, v);", "const s = sessionStorage;\ns.setItem(k, v);"]) expect(writesBrowserStorage(code), code).toBe(true);
    for (const code of ["const x = localStorage.getItem('a')", "localStorage.removeItem('a')", "map.setItem(k, v)", "// uses localStorage elsewhere"]) expect(writesBrowserStorage(code), code).toBe(false);
  });
  it("the Records screen writes browser storage only through lib/private-drafts.ts", () => {
    expect(writesBrowserStorage(src("components/records/records-view.tsx"))).toBe(false);
    expect(src("components/records/records-view.tsx")).not.toMatch(/recorddraft/);
  });
});
