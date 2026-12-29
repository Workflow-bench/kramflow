import { beforeEach, describe, expect, it } from "vitest";
import { combineWork, countWork, discardGeneration, discardLocalWork, hasContent, localWorkSummary, localWorkSummaryChecked, purgeDraftsFor, registerLiveWork, storedWork, writeDraft, DRAFT_MAX_AGE_MS } from "@/lib/private-drafts";
import { setSessionUserId } from "@/lib/auth/session-identity";
import { DISCARD_INCOMPLETE_TEXT, localWorkLines, localWorkRisk, SIGN_OUT_CLOSING } from "@/lib/nav/work-risk";

// A browser-like Storage: stored keys are the object's own enumerable keys (as Object.keys(localStorage) shows them); the methods are not.
function makeStorage(over: Partial<Record<"getItem" | "setItem" | "removeItem", (...a: string[]) => unknown>> = {}) {
  const st: Record<string, unknown> = {};
  const base: Record<string, (...a: string[]) => unknown> = {
    getItem: (k: string) => (Object.prototype.hasOwnProperty.call(st, k) ? String(st[k]) : null),
    setItem: (k: string, v: string) => { st[k] = String(v); },
    removeItem: (k: string) => { delete st[k]; },
    clear: () => { for (const k of Object.keys(st)) delete st[k]; },
  };
  for (const [name, fn] of Object.entries({ ...base, ...over })) Object.defineProperty(st, name, { value: fn, enumerable: false });
  return st as unknown as Storage;
}
type Win = { localStorage: Storage; addEventListener: () => void; removeEventListener: () => void; dispatchEvent: () => boolean };
const win = (globalThis as unknown as { window: Win });
win.window = { localStorage: makeStorage(), addEventListener() {}, removeEventListener() {}, dispatchEvent: () => true };
const localStorage = win.window.localStorage;
/** Run with a storage that behaves as the browser says: denied (every access throws), unreadable keys, or a removal that fails. */
function withStorage(replacement: Storage | "denied", fn: () => void) {
  const real = win.window.localStorage;
  if (replacement === "denied") Object.defineProperty(win.window, "localStorage", { configurable: true, get() { throw new DOMException("denied", "SecurityError"); } });
  else Object.defineProperty(win.window, "localStorage", { configurable: true, value: replacement, writable: true });
  try { fn(); } finally { Object.defineProperty(win.window, "localStorage", { configurable: true, value: real, writable: true }); }
}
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
  it("for a known account it removes only the legacy drafts (the behaviour it already had); another account's work stays, for that account", () => {
    purgeDraftsFor("user-a");
    expect(left()).toEqual([A, A2, B, "unrelated"].sort());
  });
  it("when nobody is signed in it removes no private draft: a session that ended by itself is not a decision to discard", () => {
    purgeDraftsFor(null);
    expect(left()).toEqual([A, A2, B, "unrelated"].sort());
  });
  it("it adds NO expiry policy: an old or unreadable value is left alone (an account's own read still drops its own expired entry, as before)", () => {
    localStorage.setItem(A, wrap({ body: "old" }, Date.now() - DRAFT_MAX_AGE_MS - 1000));
    localStorage.setItem(B, "not json");
    purgeDraftsFor("user-a");
    purgeDraftsFor(null);
    expect(left()).toEqual([A, A2, B, "unrelated"].sort());
  });
});

describe("discardLocalWork (KF-17)", () => {
  it("removes every draft and the queue of ONE account in every event, and nothing of another account or unrelated keys; says it is complete", () => {
    expect(discardLocalWork("user-a")).toEqual({ removed: 2, remaining: 0, complete: true });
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
    expect(discardLocalWork("")).toEqual({ removed: 0, remaining: 0, complete: true });
    expect(left()).toEqual([A, A2, B, LEGACY, "unrelated"].sort());
  });
  it("is NOT complete when storage refuses a removal: what is left is counted, never reported as discarded", () => {
    const st: Storage = makeStorage({ removeItem: (k: string) => { if (k === A) throw new DOMException("quota", "QuotaExceededError"); delete (st as unknown as Record<string, unknown>)[k]; } });
    for (const k of [A, A2, B]) st.setItem(k, wrap({ body: "x" }));
    withStorage(st, () => {
      const r = discardLocalWork("user-a");
      expect(r.complete).toBe(false);
      expect(r.remaining).toBe(1);
      expect(r.removed).toBe(1);
    });
  });
  it("is NOT complete when storage is denied: nothing could be removed and nothing is claimed", () => {
    withStorage("denied", () => expect(discardLocalWork("user-a")).toEqual({ removed: 0, remaining: 0, complete: false }));
  });
});

describe("what the account holds: stored work and work held on pages, each item once (KF-17)", () => {
  it("counts unsent drafts and queued, sending and unknown notes of that account only, across events", () => {
    localStorage.setItem(A2, wrap({ entries: [entry(1, "queued"), entry(2, "queued"), entry(3, "sending"), entry(4, "unknown"), entry(5, "refused", null)], gone: {} }));
    const none = { memoryDrafts: 0, memoryNotes: 0, uncertain: false };
    expect(localWorkSummary("user-a")).toEqual({ drafts: 1, queued: 2, sending: 1, unknown: 1, ...none });
    expect(localWorkSummary("user-b")).toEqual({ drafts: 1, queued: 0, sending: 0, unknown: 0, ...none });
    expect(localWorkSummary("nobody")).toEqual({ drafts: 0, queued: 0, sending: 0, unknown: 0, ...none });
    expect(localWorkSummary(null)).toEqual({ drafts: 0, queued: 0, sending: 0, unknown: 0, ...none });
  });
  it("ignores an empty draft (and one that only holds the target the page set), an expired value and a refused note (its text is already gone)", () => {
    localStorage.setItem(A, wrap({}));
    localStorage.setItem(A2, wrap({ entries: [entry(1, "refused", null)], gone: {} }, Date.now() - DRAFT_MAX_AGE_MS - 1000));
    expect(localWorkSummary("user-a")).toMatchObject({ drafts: 0, queued: 0, sending: 0, unknown: 0, uncertain: false });
    localStorage.setItem(A, wrap({ targetKind: "cue", targetId: "c1", body: "  " }));
    expect(localWorkSummary("user-a")).toMatchObject({ drafts: 0 });
  });
  it("work held on an open page is added; the SAME draft or note held on the page and kept on the device is ONE item, in its worst state", () => {
    localStorage.setItem(A2, wrap({ entries: [entry(1, "queued"), entry(2, "queued")], gone: {} }));
    const off = registerLiveWork(() => [
      { id: "draft:event-1:comment", state: "draft" },                 // also on the device: not counted twice
      { id: `note:${QID(1)}`, state: "sending" },                     // also on the device, worse state on the page: one note, "sending"
      { id: "draft:event-9:task", state: "draft", memoryOnly: true }, // the device could not keep this one
      { id: `note:${QID(7)}`, state: "queued", memoryOnly: true },    // a note only the page holds
    ]);
    try {
      expect(localWorkSummary("user-a")).toEqual({ drafts: 2, queued: 2, sending: 1, unknown: 0, memoryDrafts: 1, memoryNotes: 1, uncertain: false });
      expect(localWorkSummary(null)).toMatchObject({ drafts: 0, queued: 0 }); // pages' work is attributed to the signed-in account only
    } finally { off(); }
    expect(localWorkSummary("user-a")).toMatchObject({ drafts: 1, queued: 2, memoryDrafts: 0 }); // unregistered: back to what the device holds
  });
  it("combineWork: an item marked memory-only stays marked even when an older copy is kept; ids never merge across kinds", () => {
    const r = combineWork([{ id: "draft:e:k", state: "draft" }], [{ id: "draft:e:k", state: "draft", memoryOnly: true }, { id: "note:1", state: "unknown" }]);
    expect(r).toHaveLength(2);
    expect(r.find((x) => x.id === "draft:e:k")?.memoryOnly).toBe(true);
    expect(countWork(r, false)).toMatchObject({ drafts: 1, unknown: 1, memoryDrafts: 1 });
  });
  it("hasContent: typed text counts; the target a page sets, blanks and empty lists do not", () => {
    expect(hasContent({ body: "hi" })).toBe(true);
    expect(hasContent({ items: ["a"] })).toBe(true);
    expect(hasContent({ targetKind: "cue", targetId: "c" })).toBe(false);
    expect(hasContent({ body: "   ", items: [] })).toBe(false);
    expect(hasContent({})).toBe(false);
    expect(hasContent(null)).toBe(false);
  });
  it("UNCERTAIN, never zero: storage denied, a value that cannot be read, or an identity not known yet say so", () => {
    withStorage("denied", () => expect(storedWork("user-a")).toEqual({ items: [], uncertain: true }));
    expect(storedWork(undefined)).toEqual({ items: [], uncertain: true });
    expect(storedWork(null)).toEqual({ items: [], uncertain: false });
    localStorage.setItem("kramflow-draft:records:user-a:event-3:comment", "{not json");
    expect(storedWork("user-a").uncertain).toBe(true);
    expect(storedWork("user-a").items.map((i) => i.id)).toContain("draft:event-1:comment"); // what could be read is still listed
    expect(localWorkSummary("user-b").uncertain).toBe(false); // another account's unreadable value says nothing about this one
    const throwing = makeStorage({ getItem: () => { throw new Error("boom"); } });
    throwing.setItem(A, wrap({ body: "x" }));
    withStorage(throwing, () => expect(storedWork("user-a").uncertain).toBe(true));
  });
  it("the risk is the worst of unknown, sending, then anything unsent or uncertain, else none", () => {
    const z = { drafts: 0, queued: 0, sending: 0, unknown: 0, memoryDrafts: 0, memoryNotes: 0, uncertain: false };
    expect(localWorkRisk(z)).toBe("none");
    expect(localWorkRisk({ ...z, drafts: 1 })).toBe("unsaved");
    expect(localWorkRisk({ ...z, queued: 2 })).toBe("unsaved");
    expect(localWorkRisk({ ...z, uncertain: true })).toBe("unsaved");
    expect(localWorkRisk({ ...z, queued: 2, sending: 1 })).toBe("sending");
    expect(localWorkRisk({ ...z, drafts: 1, queued: 2, sending: 1, unknown: 1 })).toBe("unknown");
  });
  it("the words say queued notes are NOT sent, a sent request is NOT cancelled, page-only work is LOST, and uncertainty is said, never 'nothing'", () => {
    const z = { drafts: 0, queued: 0, sending: 0, unknown: 0, memoryDrafts: 0, memoryNotes: 0, uncertain: false };
    const text = localWorkLines({ ...z, drafts: 2, queued: 1, sending: 3, unknown: 1 }).join(" ");
    expect(text).toContain("2 unsent drafts");
    expect(text).toContain("1 note is waiting to send. It will not be sent when you sign out.");
    expect(text).toContain("3 notes are still being sent. Signing out does not wait for them or cancel them.");
    expect(text).toContain("does not cancel or undo a request that was already sent");
    expect(text).not.toMatch(/will be sent|are sent for you|saved for later/i);
    const mem = localWorkLines({ ...z, drafts: 3, memoryDrafts: 2 }).join(" ");
    expect(mem).toContain("1 unsent draft on this device.");
    expect(mem).toContain("2 unsent drafts exist only on this page: this device could not keep them, so signing out loses them for good.");
    const unsure = localWorkLines({ ...z, uncertain: true }).join(" ");
    expect(unsure).toContain("would not say what, if anything, this device keeps");
    expect(unsure).toContain("cannot be counted");
    expect(unsure).not.toMatch(/\bno (unsent )?work\b|nothing (is )?(kept|saved|unsent)/i);
    expect(DISCARD_INCOMPLETE_TEXT).toContain("could not remove all");
    expect(DISCARD_INCOMPLETE_TEXT).toContain("does not show it to anyone who signs in here");
    // Accurate about what the protection is: the app does not show it, but the storage is not encrypted and can be inspected.
    expect(DISCARD_INCOMPLETE_TEXT).toContain("It is not encrypted");
    expect(DISCARD_INCOMPLETE_TEXT).toContain("anyone who can inspect this browser's storage can read it");
    expect(DISCARD_INCOMPLETE_TEXT).not.toMatch(/\b(secure|private|protected|safe)\b/i);
  });
  it("the sign-out question tells the person that edits made while the sign-out waits are discarded too, and that the page takes none", () => {
    expect(SIGN_OUT_CLOSING).toContain("including anything you type or change while the sign-out is waiting for an answer");
    expect(SIGN_OUT_CLOSING).toContain("takes no more edits until the answer arrives");
    expect(SIGN_OUT_CLOSING).toContain("if the sign-out is refused, you can keep editing and nothing is lost");
  });
});

// A note is on its way the moment a tab takes its send lock, BEFORE anything is stored that says "sending" (KF-17, other-tab sends).
describe("localWorkSummaryChecked counts notes any tab is sending right now", () => {
  const nav = globalThis as unknown as { navigator?: unknown };
  const realNav = Object.getOwnPropertyDescriptor(globalThis, "navigator");
  const withLocks = async (locks: unknown, fn: () => Promise<void>) => {
    Object.defineProperty(globalThis, "navigator", { configurable: true, value: { locks }, writable: true });
    try { await fn(); } finally { if (realNav) Object.defineProperty(globalThis, "navigator", realNav); else delete nav.navigator; }
  };
  const held = (...names: string[]) => ({ request: () => Promise.resolve(), query: () => Promise.resolve({ held: names.map((name) => ({ name })), pending: [] }) });
  const lockOf = (user: string, eventId: string, id: string) => `kramflow-send:${user}:${eventId}:${id}`;
  it("a note whose lock is held but that nothing stored mentions yet is ONE sending note; none held and nothing stored is nothing, and exactly", async () => {
    localStorage.clear();
    await withLocks(held(lockOf("user-a", "event-1", QID(1))), async () => {
      expect(await localWorkSummaryChecked("user-a")).toMatchObject({ sending: 1, queued: 0, drafts: 0, uncertain: false });
    });
    await withLocks(held(), async () => { expect(await localWorkSummaryChecked("user-a")).toEqual({ drafts: 0, queued: 0, sending: 0, unknown: 0, memoryDrafts: 0, memoryNotes: 0, uncertain: false }); });
  });
  it("a stored queued note whose lock another tab holds is ONE note, and the worse state (sending) wins; a lock of another account is never counted", async () => {
    localStorage.clear();
    localStorage.setItem(A2, wrap({ entries: [entry(1, "queued")], gone: [] }));
    await withLocks(held(lockOf("user-a", "event-2", QID(1)), lockOf("user-b", "event-2", QID(9))), async () => {
      expect(await localWorkSummaryChecked("user-a")).toMatchObject({ sending: 1, queued: 0, uncertain: false });
    });
  });
  it("where the locks cannot be read (unsupported, or the read fails) the count says it cannot be complete, never an exact number or 'nothing'", async () => {
    localStorage.clear();
    await withLocks(undefined, async () => { expect(await localWorkSummaryChecked("user-a")).toMatchObject({ sending: 0, uncertain: true }); });
    await withLocks({ request: () => Promise.resolve(), query: () => Promise.reject(new Error("no")) }, async () => { expect(await localWorkSummaryChecked("user-a")).toMatchObject({ uncertain: true }); });
    expect(localWorkRisk(await (async () => { let w!: Awaited<ReturnType<typeof localWorkSummaryChecked>>; await withLocks(undefined, async () => { w = await localWorkSummaryChecked("user-a"); }); return w; })())).toBe("unsaved");
  });
  it("nobody signed in has nothing to count and nothing uncertain", async () => {
    await withLocks(undefined, async () => { expect(await localWorkSummaryChecked(null)).toMatchObject({ drafts: 0, queued: 0, sending: 0, unknown: 0, uncertain: false }); });
  });
});

describe("writeDraft with a fence (KF-17)", () => {
  it("removes what it just wrote, and reports false, when the fence no longer holds right after the write (a discard began meanwhile)", () => {
    setSessionUserId("user-a");
    expect(writeDraft("event-1", "comment", { body: "kept" }, true, "user-a", () => true)).toBe(true);
    expect(localStorage.getItem("kramflow-draft:records:user-a:event-1:comment")).toContain("kept");
    expect(writeDraft("event-1", "comment", { body: "late" }, true, "user-a", () => false)).toBe(false);
    expect(localStorage.getItem("kramflow-draft:records:user-a:event-1:comment")).toBeNull();
    setSessionUserId(null);
  });
  it("is refused for an owner that is no longer signed in, and while nobody is signed in", () => {
    setSessionUserId("user-b");
    expect(writeDraft("event-1", "comment", { body: "x" }, true, "user-a")).toBe(false);
    setSessionUserId(null);
    expect(writeDraft("event-1", "comment", { body: "x" }, true, "user-a")).toBe(false);
    expect(localStorage.getItem("kramflow-draft:records:user-a:event-1:comment")).toBe(wrap({ body: "x" }, JSON.parse(localStorage.getItem("kramflow-draft:records:user-a:event-1:comment")!).savedAt)); // the seeded value is untouched
  });
});
