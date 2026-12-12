// R3-F1: lets a test give the guard's own check a chosen HTTP 200 body (raw text), a stalled body or a given status, on top of
// the scripted world of access-guard-fixture.ts. Unset, the guard fixture answers as the real route does. SYNTHETIC transport.
/* eslint-disable @typescript-eslint/no-explicit-any */
import "./access-guard-fixture";
export * from "./access-guard-fixture";

const w = window as any;
const prior = window.fetch;
window.fetch = (async (input: any, init: any) => {
  const c = w.__confirm as { body?: string; stall?: boolean; status?: number } | undefined;
  if (c && new Headers(init?.headers).get("x-kf-access-probe") === "1") {
    w.__g.probes.push({ event: "scripted", user: null, aborted: false });
    const headers = { "content-type": "application/json" };
    if (c.stall) return new Response(new ReadableStream({ start(ctl) { ctl.enqueue(new TextEncoder().encode('{"ok":true,')); } }), { status: 200, headers });
    return new Response(c.body ?? "", { status: c.status ?? 200, headers });
  }
  return prior(input, init);
}) as typeof fetch;
