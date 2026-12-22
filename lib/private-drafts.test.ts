import { beforeEach, describe, expect, it } from "vitest";
import { discardGeneration, discardLocalWork, localWorkSummary, purgeDraftsFor, DRAFT_MAX_AGE_MS } from "@/lib/private-drafts";
import { localWorkLines, localWorkRisk } from "@/lib/nav/work-risk";

// A browser-like Storage: stored keys are the object's own enumerable keys (as Object.keys(localStorage) shows them); the methods are not.
function makeStorage() {
  const st: Record<string, unknown> = {};
  for (const [name, fn] of Object.entries({
    getItem: (k: string) => (Object.prototype.hasOwnProperty.call(st, k) ? String(st[k]) : null),
    setItem: (k: string, v: string) => { st[k] = String(v); },
    removeItem: (k: string) => { delete st[k]; },
    clear: () => { for (const k of Object.keys(st)) delete st[k]; },
  })) Object.defineProperty(st, name, { value: fn, enumerable: false });
  return st as unknown as Storage;
}
(globalThis as unknown as { window: { localStorage: Storage } }).window = { localStorage: makeStorage() };
const localStorage = (globalThis as unknown as { window: { localStorage: Storage } }).window.localStorage;
const A = "kramflow-draft:records:user-a:event-1:comment";
const A2 = "kramflow-draft:records:user-a:event-2:queue";
const B = "kramflow-draft:records:user-b:event-1:comment";
const LEGACY = "kramflow.recorddraft.v1.event-1";
const wrap = (data: unknown, savedAt = Date.now()) => JSON.stringify({ v: 1, savedAt, data });
const QID = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const entry = (n: number, state: string, data: unknown = { body: "x" }) => ({ id: QID(n), seq: n, kind: "comment", data, createdAt: Date.now(), state, note: null });
beforeEach(() => { localStorage.clear(); for (const k of [A, A2, B]) localStorage.setItem(k, wrap({ body: "x" })); localStorage.setItem(LEGACY, "{}"); localStorage.setItem("unrelated", "keep"); });
const left = () => Object.keys(localStorage).sort();

describe("purgeDraftsFor never throws work away (KF-03, KF-17)", () => {
  it("while the identity is not known yet (undefined) nothing is removed, in any event", () => {
    purgeDraftsFor(undefined);
    expect(left()).toEqual([A, A2, B, LEGACY, "unrelated"].sort());
  });
  it("for a known account it removes only the legacy drafts; another account's fresh work stays, for that account", () => {
    purgeDraftsFor("user-a");
    expect(left()).toEqual([A, A2, B, "unrelated"].sort());
  });
  it("when nobody is signed in it removes no private draft: a session that ended by itself is not a decision to discard", () => {
    purgeDraftsFor(null);
    expect(left()).toEqual([A, A2, B, "unrelated"].sort());
  });
  it("it removes work older than the keeping period, and values it cannot read, whoever they belong to", () => {
    localStorage.setItem(A, wrap({ body: "old" }, Date.now() - DRAFT_MAX_AGE_MS - 1000));
    localStorage.setItem(B, "not json");
    purgeDraftsFor("user-a");
    expect(left()).toEqual([A2, "unrelated"].sort());
  });
});

describe("discardLocalWork (KF-17)", () => {
  it("removes every draft and the queue of ONE account in every event, and nothing of another account or unrelated keys", () => {
    expect(discardLocalWork("user-a")).toBe(2);
    expect(left()).toEqual([B, LEGACY, "unrelated", "kramflow-discard-gen:user-a"].sort());
  });
  it("an account id that is a prefix of another does not touch the other", () => {
    localStorage.setItem("kramflow-draft:records:user-a2:event-1:comment", wrap({ body: "x" }));
    discardLocalWork("user-a");
    expect(left()).toContain("kramflow-draft:records:user-a2:event-1:comment");
  });
  it("changes the account's discard generation each time, and not another account's", () => {
    expect(discardGeneration("user-a")).toBe("0");
    discardLocalWork("user-a");
    expect(discardGeneration("user-a")).toBe("1");
    discardLocalWork("user-a");
    expect(discardGeneration("user-a")).toBe("2");
    expect(discardGeneration("user-b")).toBe("0");
  });
  it("with no account id it removes nothing", () => {
    expect(discardLocalWork("")).toBe(0);
    expect(left()).toEqual([A, A2, B, LEGACY, "unrelated"].sort());
  });
});

describe("localWorkSummary and what the sign-out question says (KF-17)", () => {
  it("counts unsent drafts and queued, sending and unknown notes of that account only, across events", () => {
    localStorage.setItem(A2, wrap({ entries: [entry(1, "queued"), entry(2, "queued"), entry(3, "sending"), entry(4, "unknown"), entry(5, "refused", null)], gone: {} }));
    expect(localWorkSummary("user-a")).toEqual({ drafts: 1, queued: 2, sending: 1, unknown: 1 });
    expect(localWorkSummary("user-b")).toEqual({ drafts: 1, queued: 0, sending: 0, unknown: 0 });
    expect(localWorkSummary("nobody")).toEqual({ drafts: 0, queued: 0, sending: 0, unknown: 0 });
    expect(localWorkSummary(null)).toEqual({ drafts: 0, queued: 0, sending: 0, unknown: 0 });
  });
  it("ignores an empty draft, an expired value and a refused note (its text is already gone)", () => {
    localStorage.setItem(A, wrap({}));
    localStorage.setItem(A2, wrap({ entries: [entry(1, "refused", null)], gone: {} }, Date.now() - DRAFT_MAX_AGE_MS - 1000));
    expect(localWorkSummary("user-a")).toEqual({ drafts: 0, queued: 0, sending: 0, unknown: 0 });
  });
  it("the risk is the worst of unknown, sending, then anything unsent, else none", () => {
    expect(localWorkRisk({ drafts: 0, queued: 0, sending: 0, unknown: 0 })).toBe("none");
    expect(localWorkRisk({ drafts: 1, queued: 0, sending: 0, unknown: 0 })).toBe("unsaved");
    expect(localWorkRisk({ drafts: 0, queued: 2, sending: 0, unknown: 0 })).toBe("unsaved");
    expect(localWorkRisk({ drafts: 0, queued: 2, sending: 1, unknown: 0 })).toBe("sending");
    expect(localWorkRisk({ drafts: 1, queued: 2, sending: 1, unknown: 1 })).toBe("unknown");
  });
  it("the words say queued notes are NOT sent, a sent request is NOT cancelled, and never promise otherwise", () => {
    const text = localWorkLines({ drafts: 2, queued: 1, sending: 3, unknown: 1 }).join(" ");
    expect(text).toContain("2 unsent drafts");
    expect(text).toContain("1 note is waiting to send. It will not be sent when you sign out.");
    expect(text).toContain("3 notes are still being sent. Signing out does not wait for them or cancel them.");
    expect(text).toContain("does not cancel or undo a request that was already sent");
    expect(text).not.toMatch(/will be sent|are sent for you|saved for later/i);
  });
});
