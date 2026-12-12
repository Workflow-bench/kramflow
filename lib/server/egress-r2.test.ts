import { describe, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));
import { egressGet, EgressRefused, type EgressDeps } from "./egress";

// R2-F4, fake DNS and fake socket only: the abort bound covers resolution too.
class CountingSignal extends EventTarget {
  aborted = false;
  adds = 0; removes = 0;
  addEventListener(t: string, l: EventListenerOrEventListenerObject | null, o?: AddEventListenerOptions | boolean) { if (t === "abort") this.adds++; super.addEventListener(t, l, o); }
  removeEventListener(t: string, l: EventListenerOrEventListenerObject | null, o?: EventListenerOptions | boolean) { if (t === "abort") this.removes++; super.removeEventListener(t, l, o); }
  abort() { this.aborted = true; this.dispatchEvent(new Event("abort")); }
}
const req = (signal: CountingSignal) => ({ host: "api.example", path: "/feed", headers: {}, signal: signal as unknown as AbortSignal, maxBytes: 100 });
const ok = { status: 200, headers: {}, body: "{}" };

describe("egress abort bounds include DNS resolution", () => {
  it("an already-aborted signal rejects at once and never resolves or connects", async () => {
    const s = new CountingSignal(); s.abort();
    const resolve = vi.fn(async () => ["93.184.216.34"]); const connect = vi.fn(async () => ok);
    await expect(egressGet({ resolve, connect }, req(s))).rejects.toMatchObject({ name: "AbortError" });
    expect(resolve).not.toHaveBeenCalled(); expect(connect).not.toHaveBeenCalled();
  });
  it("abort during a resolver that never answers settles promptly, opens no socket, and leaves no listener", async () => {
    const s = new CountingSignal(); const connect = vi.fn(async () => ok);
    const p = egressGet({ resolve: () => new Promise<string[]>(() => {}), connect }, req(s)).then(() => "resolved", (e) => e.name);
    s.abort();
    expect(await Promise.race([p, new Promise((r) => setTimeout(() => r("PENDING"), 50))])).toBe("AbortError");
    expect(connect).not.toHaveBeenCalled();
    expect(s.removes).toBe(s.adds);
  });
  it("a resolver that answers LATE, after the abort, can never open a socket", async () => {
    const s = new CountingSignal(); const connect = vi.fn(async () => ok);
    let answer!: (a: string[]) => void;
    const p = egressGet({ resolve: () => new Promise<string[]>((r) => { answer = r; }), connect }, req(s)).catch((e) => e.name);
    s.abort(); expect(await p).toBe("AbortError");
    answer(["93.184.216.34"]); await new Promise((r) => setTimeout(r, 10));
    expect(connect).not.toHaveBeenCalled();
  });
  it("a resolver that answers while the signal is already expired but before the listener ran still opens nothing", async () => {
    const s = new CountingSignal(); const connect = vi.fn(async () => ok);
    const p = egressGet({ resolve: async () => { s.aborted = true; return ["93.184.216.34"]; }, connect }, req(s)).catch((e) => e.name);
    expect(await p).toBe("AbortError"); expect(connect).not.toHaveBeenCalled();
  });
  it("ordinary success, validation, pinning and multiple addresses are preserved, and listeners are cleaned", async () => {
    const s = new CountingSignal();
    const connect = vi.fn().mockRejectedValueOnce(new Error("down")).mockResolvedValueOnce(ok);
    const r = await egressGet({ resolve: async () => ["93.184.216.34", "93.184.216.35"], connect } as EgressDeps, req(s));
    expect(r.status).toBe(200);
    expect(connect.mock.calls.map((c) => c[0])).toEqual(["93.184.216.34", "93.184.216.35"]);
    expect(s.removes).toBe(s.adds);
    await expect(egressGet({ resolve: async () => ["10.0.0.1"], connect }, req(new CountingSignal()))).rejects.toBeInstanceOf(EgressRefused);
    await expect(egressGet({ resolve: async () => ["93.184.216.34"], connect: vi.fn().mockRejectedValue(new Error("x")) }, req(new CountingSignal()))).rejects.toMatchObject({ reason: "all_failed" });
  });
  it("abort during connect rejects even when the socket ignores the signal", async () => {
    const s = new CountingSignal();
    const p = egressGet({ resolve: async () => ["93.184.216.34"], connect: () => new Promise(() => {}) }, req(s)).catch((e) => e.name);
    await new Promise((r) => setTimeout(r, 5)); s.abort();
    expect(await p).toBe("AbortError"); expect(s.removes).toBe(s.adds);
  });
});
