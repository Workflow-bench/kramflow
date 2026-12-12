// Mounted consumer of the REAL useDisplayView, the REAL display engine (its token poll loop), the REAL LinkInvalid and DisplayShell.
// Only the network is replaced: every /api/display-view request becomes a deferred promise the test answers by hand, in any order. Time is
// controlled too (Date.now skew, the poll interval and the 10 s read timeout are fired by the test). Synthetic fixture transport: no server, no
// real share token, not a production revocation test.
import { useState } from "react";
import { createRoot } from "react-dom/client";
import { useDisplayView } from "@/lib/use-display-view";
import { LinkInvalid } from "@/components/auth/link-invalid";
import { DisplayShell } from "@/components/display-engine/display-shell";
import { DisplayEngineProvider } from "@/lib/display-engine/context";
import { useDisplayEngine } from "@/lib/display-engine/store";
import { OutputReadinessStrip } from "@/components/display-engine/output-readiness-strip";

type Pending = { url: string; resolve: (r: Response) => void; reject: (e: unknown) => void; signal?: AbortSignal | null };
const w = window as unknown as { __h: Record<string, unknown>; __cfg: { tokens?: string[] } };
const reqs: Pending[] = [];
const intervals = new Map<number, () => void>();
const timeouts = new Map<number, () => void>();
let skew = 0;
const realNow = Date.now.bind(Date);
Date.now = () => realNow() + skew;
let id = 1000;
const realSetInterval = window.setInterval.bind(window);
void realSetInterval;
window.setInterval = ((cb: () => void, ms?: number) => { if (ms === 2500) { intervals.set(++id, cb); return id; } return realSetInterval(cb, ms); }) as typeof window.setInterval;
const realClearInterval = window.clearInterval.bind(window);
window.clearInterval = ((i?: number) => { if (i !== undefined && intervals.has(i)) intervals.delete(i); else realClearInterval(i); }) as typeof window.clearInterval;
const realSetTimeout = window.setTimeout.bind(window);
const realClearTimeout = window.clearTimeout.bind(window);
window.setTimeout = ((cb: () => void, ms?: number, ...a: unknown[]) => { if (ms === 10000) { timeouts.set(++id, cb); return id; } return realSetTimeout(cb, ms, ...a); }) as typeof window.setTimeout;
window.clearTimeout = ((i?: number) => { if (i !== undefined && timeouts.has(i)) timeouts.delete(i); else realClearTimeout(i); }) as typeof window.clearTimeout;

const J = (b: unknown) => new Response(JSON.stringify(b), { status: 200, headers: { "Content-Type": "application/json" } });
window.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
  const url = String(input);
  if (!url.startsWith("/api/display-view")) return Promise.resolve(J({ ok: true }));
  return new Promise<Response>((resolve, reject) => {
    const p: Pending = { url, resolve, reject, signal: init?.signal };
    init?.signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")));
    reqs.push(p);
  });
}) as typeof fetch;

const body = (title: string, version: number, ready: boolean, readiness?: unknown) => ({
  ...(readiness ? { readiness } : {}),
  ok: true, eventId: "e1", eventName: "Synthetic event",
  sessions: [{ id: "s1", items: [{ title }] }],
  liveState: { active_session_id: "s1", progress_by_session: { s1: { currentOrder: version } }, paused_at: null },
  output: { plan: { status: "current-issue", version }, run: { state: "none" } },
  displayState: { speaker_ready: { general: ready }, timer: null, hold: null }, displayRegistry: [], displayBroadcasts: [],
});
w.__h = {
  /** Requests so far: index, url, state. */
  list: () => reqs.map((r, i) => ({ i, url: r.url, aborted: !!r.signal?.aborted })),
  count: () => reqs.length,
  ok: (i: number, title: string, version: number, ready = false, readiness?: unknown) => reqs[i].resolve(J(body(title, version, ready, readiness))),
  refuse: (i: number, reason: string) => reqs[i].resolve(J({ ok: false, reason })),
  serverError: (i: number) => reqs[i].resolve(J({ ok: false, error: "boom" })),
  fail: (i: number) => reqs[i].reject(new TypeError("network down")),
  /** One poll interval passes: time moves 2.5 s and every live poll timer fires. */
  tick: () => { skew += 2500; [...intervals.values()].forEach((f) => f()); },
  intervalsLive: () => intervals.size,
  /** The 10 s read timeout fires for every request still waiting. */
  timeoutAll: () => [...timeouts.values()].forEach((f) => f()),
};

function View({ token }: { token: string }) {
  const v = useDisplayView({ token, displayType: "general" });
  const engine = useDisplayEngine();
  return (
    <>
      <p data-engine>{JSON.stringify(engine.state.speakerReady)}</p>
      <p data-meta>{`access=${v.accessError ?? "none"} conn=${v.connectionStatus} ver=${v.output?.plan.version ?? "none"}`}</p>
      {v.accessError ? <LinkInvalid reason={v.accessError} /> : (
        <DisplayShell wakeLockEnabled={false} connectionStatus={v.connectionStatus} lastUpdatedAt={v.lastUpdatedAt} output={v.output}>
          <h1 data-title style={{ fontSize: 32 }}>{v.sessions[0]?.items[0]?.title ?? "Waiting for initial response"}</h1>
          <OutputReadinessStrip readiness={v.readiness} connectionStatus={v.connectionStatus} lastUpdatedAt={v.lastUpdatedAt} />
        </DisplayShell>
      )}
    </>
  );
}
function App() {
  const [token, setToken] = useState<string | null>("tok-A");
  return (
    <>
      <button id="to-b" onClick={() => setToken("tok-B")}>Switch to B</button>
      <button id="unmount" onClick={() => setToken(null)}>Unmount</button>
      {token && <DisplayEngineProvider token={token} displayType="general"><View token={token} /></DisplayEngineProvider>}
    </>
  );
}
createRoot(document.getElementById("root")!).render(<App />);
