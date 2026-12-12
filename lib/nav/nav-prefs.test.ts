import { describe, expect, it } from "vitest";
import { DEFAULT_PINNED } from "./destinations";
import { UNREADABLE_RAW, describeRead, parsePrefs, pinnedFrom, prefsKey, readRaw, savePrefs, signature } from "./nav-prefs";

function mem(opts: { throwSet?: boolean; silent?: boolean; throwGet?: boolean } = {}) {
  const m = new Map<string, string>();
  return {
    map: m,
    getItem: (k: string) => { if (opts.throwGet) throw new Error("denied"); return m.has(k) ? m.get(k)! : null; },
    setItem: (k: string, v: string) => { if (opts.throwSet) throw new Error("quota"); if (!opts.silent) m.set(k, v); },
    removeItem: (k: string) => { m.delete(k); },
  };
}
const U1 = "11111111-1111-4111-8111-111111111111", U2 = "22222222-2222-4222-8222-222222222222";

describe("navigation preferences", () => {
  it("missing preference → exactly the four defaults", () => {
    expect(pinnedFrom(parsePrefs(readRaw(mem(), U1)))).toEqual([...DEFAULT_PINNED]);
  });
  it("save, reload (fresh read), reset", () => {
    const s = mem();
    expect(savePrefs(s, U1, ["plan", "run", "displays", "brief", "settings"])).toEqual({ ok: true });
    expect(pinnedFrom(parsePrefs(readRaw(s, U1)))).toEqual(["plan", "run", "displays", "brief", "settings"]);
    expect(savePrefs(s, U1, [...DEFAULT_PINNED])).toEqual({ ok: true });
    expect(s.map.has(prefsKey(U1))).toBe(false); // the defaults are "nothing saved"
  });
  it("per-account isolation: A's choices never appear for B", () => {
    const s = mem();
    savePrefs(s, U1, ["plan", "help"]);
    expect(pinnedFrom(parsePrefs(readRaw(s, U2)))).toEqual([...DEFAULT_PINNED]);
    expect(pinnedFrom(parsePrefs(readRaw(s, null)))).toEqual([...DEFAULT_PINNED]); // unknown identity: no accountless key
  });
  it("keys carry the user id only — no name or email", () => {
    const s = mem();
    savePrefs(s, U1, ["plan", "help"]);
    expect([...s.map.keys()]).toEqual([prefsKey(U1)]);
    expect([...s.map.values()].join()).not.toMatch(/@|name|email/i);
  });
  it("corrupt, wrong-version and unknown-id values recover to something usable", () => {
    expect(parsePrefs("{nope").kind).toBe("recovered");
    expect(parsePrefs('{"v":9,"pinned":[]}').kind).toBe("recovered");
    expect(parsePrefs('{"v":1}').kind).toBe("recovered");
    expect(parsePrefs("null").kind).toBe("recovered");
    expect(pinnedFrom(parsePrefs('{"v":1,"pinned":["brief","brief","wat",3,"plan"]}'))).toEqual(["plan", "brief", "settings"]);
  });
  it("an explicit empty selection is saved, not mistaken for missing", () => {
    const s = mem();
    expect(savePrefs(s, U1, [])).toEqual({ ok: true });
    const read = parsePrefs(readRaw(s, U1));
    expect(read.kind).toBe("saved");
    expect(pinnedFrom(read)).toEqual(["settings"]);
  });
  it("a newly released shortcut is not appended to a saved selection", () => {
    expect(pinnedFrom(parsePrefs('{"v":1,"pinned":["plan","run","displays","settings"]}'))).not.toContain("help");
  });
  it("all optional shortcuts can be selected (no arbitrary maximum)", () => {
    const all = ["plan","run","displays","readiness","script","departments","brief","reports","coordinate","mycall","help","settings"] as const;
    const s = mem();
    savePrefs(s, U1, all);
    expect(pinnedFrom(parsePrefs(readRaw(s, U1)))).toEqual([...all]);
  });
  it("storage failures are reported honestly, never as saved", () => {
    expect(savePrefs(mem({ throwSet: true }), U1, ["help"])).toMatchObject({ ok: false, reason: "unconfirmed", step: "write" });
    expect(savePrefs(mem({ silent: true }), U1, ["help"])).toMatchObject({ ok: false, reason: "unconfirmed", step: "mismatch" });
    expect(savePrefs(null, U1, ["help"])).toMatchObject({ ok: false, reason: "unconfirmed", step: "no-storage" });
    expect(savePrefs(mem(), null, ["help"])).toEqual({ ok: false, reason: "no-user" });
    expect(readRaw(mem({ throwGet: true }), U1)).toBe(UNREADABLE_RAW); // an unreadable store is NOT a missing preference
  });
});

// Settings 11 (N03/N04): four distinct stored states, no write over an unreadable value, a recheck before writing, and "unconfirmed" instead of "nothing saved".
describe("navigation preferences: storage states and write safety (Settings 11)", () => {
  it("missing, saved, unreadable and recovered are four different reads; an unreadable store never looks like a first-time user", () => {
    expect(parsePrefs(readRaw(mem(), U1)).kind).toBe("default");
    const s = mem(); savePrefs(s, U1, ["plan", "help"]);
    expect(parsePrefs(readRaw(s, U1)).kind).toBe("saved");
    expect(parsePrefs(readRaw(mem({ throwGet: true }), U1)).kind).toBe("unreadable");
    expect(parsePrefs(readRaw(null, U1)).kind).toBe("unreadable"); // storage access itself blocked
    expect(parsePrefs("{nope").kind).toBe("recovered");
    expect(readRaw(null, null)).toBeNull(); // no account: nothing to read, not "unreadable"
    expect(UNREADABLE_RAW.charCodeAt(0)).toBeLessThan(32); // no stored JSON can equal it
    expect(pinnedFrom(parsePrefs(UNREADABLE_RAW))).toEqual([...DEFAULT_PINNED]); // the labelled fallback
  });
  it("never writes over an unreadable store: no set, no remove, a refusal that says so", () => {
    const calls: string[] = [];
    const st = { getItem: () => { throw new Error("denied"); }, setItem: () => { calls.push("set"); }, removeItem: () => { calls.push("remove"); } };
    expect(savePrefs(st, U1, ["plan", "help"])).toEqual({ ok: false, reason: "unreadable" });
    expect(savePrefs(st, U1, [...DEFAULT_PINNED])).toEqual({ ok: false, reason: "unreadable" });
    expect(calls).toEqual([]);
  });
  it("a failed verification is 'unconfirmed', not 'nothing saved': a write followed by a throwing read-back may well be stored, and the result reports what a read finds afterwards", () => {
    let stored: string | null = null;
    const st = { getItem: () => { throw new Error("readback denied"); }, setItem: (_k: string, v: string) => { stored = v; }, removeItem: () => { stored = null; } };
    // reads are denied from the start, so the guard refuses before writing; model a store that only fails AFTER the write
    let after = false;
    const st2 = { getItem: (k: string) => { if (after) throw new Error("readback denied"); return stored && k ? stored : null; }, setItem: (_k: string, v: string) => { stored = v; after = true; }, removeItem: () => { stored = null; } };
    const r = savePrefs(st2, U1, ["plan", "help", "settings"]);
    expect(r).toMatchObject({ ok: false, reason: "unconfirmed", step: "read-back", now: { kind: "unreadable" } });
    expect(stored).toContain("help"); // the value WAS stored: failure is not proof of no write
    void st;
  });
  it("silent drop, throwing set and missing storage are each unconfirmed with their own step; the reported state is what a read finds", () => {
    expect(savePrefs(mem({ silent: true }), U1, ["help"])).toMatchObject({ reason: "unconfirmed", step: "mismatch", now: { kind: "default" } });
    expect(savePrefs(mem({ throwSet: true }), U1, ["help"])).toMatchObject({ reason: "unconfirmed", step: "write", now: { kind: "default" } });
    const removing = { ...mem(), getItem: () => "x", removeItem: () => {} };
    expect(savePrefs(removing, U1, [...DEFAULT_PINNED])).toMatchObject({ reason: "unconfirmed", step: "mismatch" });
    const removeThrows = { ...mem(), removeItem: () => { throw new Error("no"); } };
    expect(savePrefs(removeThrows, U1, [...DEFAULT_PINNED])).toMatchObject({ reason: "unconfirmed", step: "remove" });
  });
  it("recheck before writing: if the saved choice no longer matches what editing started from, nothing is written and the new state is reported; a matching baseline writes", () => {
    const s = mem(); savePrefs(s, U1, ["plan", "help", "settings"]);
    const baseline = signature(readRaw(s, U1));
    // another tab saves something else
    s.map.set(prefsKey(U1), JSON.stringify({ v: 1, pinned: ["plan", "brief", "settings"] }));
    const before = s.map.get(prefsKey(U1));
    const r = savePrefs(s, U1, ["plan", "help", "readiness", "settings"], baseline);
    expect(r).toMatchObject({ ok: false, reason: "changed", now: { kind: "saved" } });
    expect(s.map.get(prefsKey(U1))).toBe(before); // untouched
    expect(savePrefs(s, U1, ["plan", "help", "readiness", "settings"], signature(before ?? null))).toEqual({ ok: true });
    // missing baseline vs now-saved, and saved baseline vs now-removed, are changes too
    const m = mem(); expect(savePrefs(m, U1, ["plan", "help"], "saved:plan,help,settings")).toMatchObject({ reason: "changed", now: { kind: "default" } });
  });
  it("signature compares meaning, not formatting; explicit default removal is 'nothing saved'; old values keep their normalisation (known ids, duplicates, unknown ids, no auto-append)", () => {
    expect(signature('{"v":1,"pinned":["plan","help","settings"]}')).toBe(signature('{ "pinned": ["plan","plan","help","wat"], "v": 1 }'));
    expect(signature(null)).toBe("default"); expect(signature(UNREADABLE_RAW)).toBe("unreadable"); expect(signature("{bad")).toBe("recovered");
    const s = mem(); savePrefs(s, U1, ["plan", "help"]); expect(savePrefs(s, U1, [...DEFAULT_PINNED])).toEqual({ ok: true }); expect(s.map.has(prefsKey(U1))).toBe(false);
    expect(pinnedFrom(parsePrefs('{"v":1,"pinned":["help","help","bogus",4,"plan","remote"]}'))).toEqual(["plan", "help", "settings"]);
  });
  it("describeRead says what a read finds now without implying how it got there", () => {
    expect(describeRead({ kind: "default" })).toMatch(/no saved shortcuts/);
    expect(describeRead({ kind: "saved", pinned: ["plan", "help", "settings"] })).toContain("Plan, Help, Settings");
    expect(describeRead({ kind: "unreadable" })).toMatch(/stored is unknown/);
    expect(describeRead({ kind: "recovered" })).toMatch(/can't be used/);
    for (const k of [{ kind: "default" }, { kind: "unreadable" }, { kind: "recovered" }] as const) expect(describeRead(k)).not.toMatch(/was saved|were saved|didn't save|nothing was saved/i);
  });
});
