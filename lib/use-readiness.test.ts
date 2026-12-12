import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
type Cache = typeof import("./readiness-cache");
type Ident = typeof import("./auth/session-identity");
let CACHE_MAX_AGE_MS: Cache["CACHE_MAX_AGE_MS"], clearOffline: Cache["clearOffline"], identityEpoch: Cache["identityEpoch"], isRefusal: Cache["isRefusal"], purgeForIdentity: Cache["purgeForIdentity"], readOffline: Cache["readOffline"], writeOffline: Cache["writeOffline"];
let setSessionUserId: Ident["setSessionUserId"];
let readCache: (e: string) => unknown;

// The offline copy: per signed-in identity and event, offered only to that identity, never after a refusal, gone when the identity changes.
const store = new Map<string, string>();
const A = "00000000-0000-4000-8000-00000000000a";
const B = "00000000-0000-4000-8000-00000000000b";
beforeEach(async () => {
  vi.resetModules(); // the identity and the purge subscription are module state: each test starts clean
  store.clear();
  const ls = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v), removeItem: (k: string) => void store.delete(k) };
  vi.stubGlobal("localStorage", new Proxy(ls, { ownKeys: () => [...store.keys()], getOwnPropertyDescriptor: (t, k) => (store.has(String(k)) ? { enumerable: true, configurable: true, value: store.get(String(k)) } : Object.getOwnPropertyDescriptor(t, k)) }));
  vi.stubGlobal("window", new EventTarget());
  vi.stubGlobal("document", { visibilityState: "visible", addEventListener: () => {}, removeEventListener: () => {} });
  ({ CACHE_MAX_AGE_MS, clearOffline, identityEpoch, isRefusal, purgeForIdentity, readOffline, writeOffline } = await import("./readiness-cache"));
  ({ setSessionUserId } = await import("./auth/session-identity"));
  ({ readCache } = await import("./use-readiness"));
  setSessionUserId(A);
});
afterEach(() => {
  setSessionUserId(null);
  vi.unstubAllGlobals();
});

describe("offline copy boundary", () => {
  it("round-trips for the same signed-in identity and event only", () => {
    expect(writeOffline("essentials", "e1", A, { x: 1 })).toBe(true);
    expect(readOffline<{ x: number }>("essentials", "e1")?.data).toEqual({ x: 1 });
    expect(readOffline("essentials", "e2")).toBeNull();
  });
  it("is never written when nobody is signed in, the identity is unknown, or the server's answer was for someone else", () => {
    expect(writeOffline("essentials", "e1", B, { x: 1 })).toBe(false); // answer for B, browser signed in as A
    setSessionUserId(null);
    expect(writeOffline("essentials", "e1", A, { x: 1 })).toBe(false);
    expect([...store.keys()]).toEqual([]);
  });
  it("account A to account B: A's copy is purged on the change and never read for B", () => {
    writeOffline("essentials", "e1", A, { secret: "crew access code" });
    writeOffline("my-call", "e1", A, { calls: 1 });
    const before = identityEpoch();
    setSessionUserId(B);
    expect(identityEpoch()).toBeGreaterThan(before);
    expect(readOffline("essentials", "e1")).toBeNull();
    expect([...store.keys()]).toEqual([]);
  });
  it("sign-out (identity null) removes everything and nothing is offered", () => {
    writeOffline("essentials", "e1", A, { x: 1 });
    setSessionUserId(null);
    expect([...store.keys()]).toEqual([]);
    expect(readOffline("essentials", "e1")).toBeNull();
  });
  it("a copy that claims another identity or an older format is refused and removed; an expired one too", () => {
    store.set(`kramflow-offline:essentials:${A}:e1`, JSON.stringify({ v: 2, userId: B, eventId: "e1", savedAt: Date.now(), data: {} }));
    expect(readOffline("essentials", "e1")).toBeNull();
    expect(store.size).toBe(0);
    store.set("kramflow-readiness-essentials:e1", JSON.stringify({ savedAt: Date.now(), essentials: [] }));
    expect(readCache("e1")).toBeNull();
    purgeForIdentity(A);
    expect(store.size).toBe(0); // the old event-only key belongs to nobody
    writeOffline("essentials", "e1", A, {});
    vi.useFakeTimers();
    vi.setSystemTime(Date.now() + CACHE_MAX_AGE_MS + 1000);
    expect(readOffline("essentials", "e1")).toBeNull();
    vi.useRealTimers();
  });
  it("corrupt or unreadable storage is 'no copy'", () => {
    store.set(`kramflow-offline:essentials:${A}:e1`, "{nope");
    expect(readOffline("essentials", "e1")).toBeNull();
    vi.stubGlobal("localStorage", { getItem: () => { throw new Error("blocked"); } });
    expect(readOffline("essentials", "e1")).toBeNull();
  });
  it("401, 403 and 404 are refusals, not outages; 500, 502 and network errors are not", () => {
    for (const s of [401, 403, 404]) expect(isRefusal(s)).toBe(true);
    for (const s of [200, 500, 502, 503, 0]) expect(isRefusal(s)).toBe(false);
  });
  it("clearOffline removes every copy", () => {
    writeOffline("essentials", "e1", A, {});
    writeOffline("my-call", "e1", A, {});
    clearOffline();
    expect(store.size).toBe(0);
  });
});
