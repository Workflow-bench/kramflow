import { describe, it, expect } from "vitest";
import { requestSignOut, requestSignOutEverywhere } from "./sign-out";

function fakeFetch(status: number, body: unknown, { throws = false } = {}): typeof fetch {
  return (async () => {
    if (throws) throw new Error("network");
    return new Response(body === undefined ? null : JSON.stringify(body), { status });
  }) as typeof fetch;
}

describe("requestSignOut (R1 M5: the agreed LOCAL acknowledgement)", () => {
  it("true only for a 200 that names the local scope", async () => {
    expect(await requestSignOut(fakeFetch(200, { ok: true, scope: "local" }))).toBe(true);
  });
  it("false for any other scope, a missing scope, a partial or unreadable body, or a wrong status, even when the body says ok", async () => {
    for (const b of [{ ok: true }, { ok: true, scope: "global" }, { ok: true, scope: "others" }, { ok: true, scope: "LOCAL" }, { ok: false, scope: "local" }, { scope: "local" }, { ok: "true", scope: "local" }, []]) expect(await requestSignOut(fakeFetch(200, b)), JSON.stringify(b)).toBe(false);
    expect(await requestSignOut(fakeFetch(200, undefined))).toBe(false);
    for (const st of [201, 202, 204, 206, 500, 401]) expect(await requestSignOut(fakeFetch(st, { ok: true, scope: "local" })), String(st)).toBe(false);
  });
  it("false when the request itself fails, and a transport that never answers (even ignoring abort) ends unconfirmed at the deadline", async () => {
    expect(await requestSignOut(fakeFetch(0, undefined, { throws: true }))).toBe(false);
    expect(await requestSignOut((() => new Promise<Response>(() => {})) as unknown as typeof fetch, 20)).toBe(false);
  });
});

describe("requestSignOutEverywhere (Settings 10)", () => {
  const ACC = "acc-1", ATT = "att-1";
  const ack = { ok: true, scope: "global", accountId: ACC, attemptId: ATT };
  it("done only for a 200 that names the global scope, this account and this attempt", async () => {
    expect((await requestSignOutEverywhere(ACC, ATT, fakeFetch(200, ack))).kind).toBe("done");
    for (const b of [{ ...ack, scope: "local" }, { ...ack, accountId: "other" }, { ...ack, attemptId: "other" }, { ok: true }, { ok: false }]) expect((await requestSignOutEverywhere(ACC, ATT, fakeFetch(200, b))).kind).toBe("unknown");
    expect((await requestSignOutEverywhere(ACC, ATT, fakeFetch(200, undefined))).kind).toBe("unknown");
  });
  it("a 4xx before any change is a refusal; a 5xx or a lost reply is unknown, never 'nothing changed'", async () => {
    for (const st of [400, 401, 403, 409]) expect(await requestSignOutEverywhere(ACC, ATT, fakeFetch(st, { ok: false }))).toEqual({ kind: "refused", status: st });
    expect((await requestSignOutEverywhere(ACC, ATT, fakeFetch(500, { ok: false }))).kind).toBe("unknown");
    expect((await requestSignOutEverywhere(ACC, ATT, fakeFetch(0, undefined, { throws: true }))).kind).toBe("unknown");
  });
  it("sends one POST with the frozen account and attempt only, and a transport that ignores abort still ends at the deadline", async () => {
    let seen: { url: string; body: string; method: string } | null = null; let n = 0;
    const f = (async (u: string, init: RequestInit) => { n++; seen = { url: u, body: String(init.body), method: String(init.method) }; return new Promise<Response>(() => {}); }) as unknown as typeof fetch;
    expect((await requestSignOutEverywhere(ACC, ATT, f, 30)).kind).toBe("unknown");
    expect(n).toBe(1);
    expect(seen).toEqual({ url: "/api/auth/logout-all", method: "POST", body: JSON.stringify({ confirm: "sign-out-everywhere", accountId: ACC, attemptId: ATT }) });
  });
  it("R1 M2: the request is NOT aborted at the deadline, so a late acknowledgement or refusal is delivered to onLate for THIS attempt only; a late unknown is not", async () => {
    let signal: AbortSignal | null | undefined; let resolve!: (r: Response) => void;
    const f = (async (_u: string, init: RequestInit) => { signal = init.signal; return new Promise<Response>((r) => { resolve = r; }); }) as unknown as typeof fetch;
    const late: unknown[] = [];
    expect((await requestSignOutEverywhere(ACC, ATT, f, 20, (o) => late.push(o))).kind).toBe("unknown");
    expect(signal).toBeUndefined(); // nothing was aborted
    resolve(new Response(JSON.stringify(ack), { status: 200 }));
    await new Promise((r) => setTimeout(r, 20));
    expect(late).toEqual([{ kind: "done" }]);
    const late2: unknown[] = [];
    let res2!: (r: Response) => void;
    const f2 = (async () => new Promise<Response>((r) => { res2 = r; })) as unknown as typeof fetch;
    await requestSignOutEverywhere(ACC, ATT, f2, 10, (o) => late2.push(o)); res2(new Response(JSON.stringify({ ok: false }), { status: 409 })); await new Promise((r) => setTimeout(r, 20));
    expect(late2).toEqual([{ kind: "refused", status: 409 }]);
    const late3: unknown[] = [];
    let res3!: (r: Response) => void;
    const f3 = (async () => new Promise<Response>((r) => { res3 = r; })) as unknown as typeof fetch;
    await requestSignOutEverywhere(ACC, ATT, f3, 10, (o) => late3.push(o)); res3(new Response("garbage", { status: 200 })); await new Promise((r) => setTimeout(r, 20));
    expect(late3).toEqual([]);
  });
});
