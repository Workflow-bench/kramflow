import "server-only";
import dns from "node:dns";
import https from "node:https";
import { checkResolved } from "@/lib/integrations/net-policy";

// The ONE outbound path for connectors (F1). It enforces the policy on the address the socket actually connects to: resolve, refuse if any answer is internal, then connect to
// that exact validated address (the hostname is only used for the TLS server name and Host header), so a second DNS answer cannot rebind the connection. It never follows a
// redirect, reads at most `maxBytes`, and gives up at `timeoutMs` for the whole exchange. Secrets arrive in headers from the caller and are never logged here.

export interface EgressRequest { host: string; path: string; headers: Record<string, string>; signal: AbortSignal; maxBytes: number }
export interface EgressResponse { status: number; headers: Record<string, string | undefined>; body: string }
export interface EgressDeps {
  resolve(host: string): Promise<string[]>;
  /** Connect to `address` (already validated) presenting `host` as the TLS name; do not follow redirects. */
  connect(address: string, req: EgressRequest): Promise<EgressResponse>;
}
export class EgressRefused extends Error { constructor(readonly reason: "no_address" | "internal_address" | "all_failed") { super(reason); } }

const aborted = () => new DOMException("The request was aborted.", "AbortError");
/**
 * Settle with `p`, or reject the moment `signal` aborts, whichever is first (R2-F4). The abort listener is always removed, a late answer from `p` is swallowed (it can no longer cause
 * anything: callers check the signal again before the next step), and nothing is left pending.
 */
function raceAbort<T>(p: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) { p.catch(() => {}); return Promise.reject(aborted()); }
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => { signal.removeEventListener("abort", onAbort); reject(aborted()); };
    signal.addEventListener("abort", onAbort, { once: true });
    p.then(
      (v) => { signal.removeEventListener("abort", onAbort); resolve(v); },
      (e) => { signal.removeEventListener("abort", onAbort); reject(e); },
    );
  });
}

export async function egressGet(deps: EgressDeps, req: EgressRequest): Promise<EgressResponse> {
  if (req.signal.aborted) throw aborted(); // already expired: do not even resolve
  const check = checkResolved(await raceAbort(deps.resolve(req.host), req.signal));
  if (req.signal.aborted) throw aborted(); // a late answer never opens a socket
  if (!check.ok) throw new EgressRefused(check.reason);
  let last: unknown = null;
  for (const address of check.addresses.slice(0, 4)) {
    if (req.signal.aborted) throw aborted();
    try { return await raceAbort(deps.connect(address, req), req.signal); } catch (e) { if (req.signal.aborted) throw aborted(); last = e; }
  }
  void last;
  throw new EgressRefused("all_failed");
}

export const realEgress: EgressDeps = {
  resolve: async (host) => (await dns.promises.lookup(host, { all: true, verbatim: true })).map((a) => a.address),
  connect: (address, req) => new Promise<EgressResponse>((resolve, reject) => {
    const r = https.request({ host: address, servername: req.host, port: 443, path: req.path, method: "GET", headers: { ...req.headers, Host: req.host }, signal: req.signal }, (res) => {
      const chunks: Buffer[] = [];
      let size = 0;
      res.on("data", (c: Buffer) => {
        size += c.length;
        if (size > req.maxBytes + 1) { res.destroy(); return; }
        chunks.push(c);
      });
      const done = () => resolve({ status: res.statusCode ?? 0, headers: Object.fromEntries(Object.entries(res.headers).map(([k, v]) => [k, Array.isArray(v) ? v[0] : v])), body: Buffer.concat(chunks).toString("utf8").slice(0, req.maxBytes + 1) });
      res.on("end", done);
      res.on("close", done); // an oversize body is cut off here; the caller sees a body longer than its limit and refuses it
      res.on("error", reject);
    });
    r.on("error", reject);
    r.end();
  }),
};
