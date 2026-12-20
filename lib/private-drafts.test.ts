import { beforeEach, describe, expect, it } from "vitest";
import { purgeDraftsFor } from "@/lib/private-drafts";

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
beforeEach(() => { localStorage.clear(); for (const k of [A, A2, B, LEGACY]) localStorage.setItem(k, "{}"); localStorage.setItem("unrelated", "keep"); });
const left = () => Object.keys(localStorage).sort();

describe("purgeDraftsFor (KF-03)", () => {
  it("while the identity is not known yet (undefined) nothing is removed, in any event", () => {
    purgeDraftsFor(undefined);
    expect(left()).toEqual([A, A2, B, LEGACY, "unrelated"].sort());
  });
  it("for a known account it removes everybody else's drafts and the legacy ones, and keeps that account's, in every event", () => {
    purgeDraftsFor("user-a");
    expect(left()).toEqual([A, A2, "unrelated"].sort());
  });
  it("when nobody is signed in (confirmed, null) it removes every private draft and nothing else", () => {
    purgeDraftsFor(null);
    expect(left()).toEqual(["unrelated"]);
  });
});
