import "../run-authority/fixture";
import { sessions } from "../run-authority/fixture";
import { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { setSessionUserId } from "@/lib/auth/session-identity";
import { ToastProvider } from "@/components/ui/toast";
import RemotePage from "@/app/e/[eventId]/remote/page";

// The ACTUAL Remote page over the shared run-authority fixture (real live store, command client, authority hook), plus controlled transports that only this suite needs: how a broadcast send is
// answered (its Response/null interface is the real wrapper's), what /runs says, and extra sessions or long names. Nothing here is a database, a display or a real account.
type W = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const w = window as unknown as W;
const cfg = w.__cfg as W;
if (cfg.empty) (sessions as W[]).splice(0);
if (cfg.two) (sessions as W[]).push({ ...sessions[0], id: "session-b", dayLabel: "Day 1", sessionLabel: "Afternoon", items: sessions[0].items.map((i: W) => ({ ...i, id: `q${i.order}` })) });
if (cfg.long) {
  const s0 = sessions[0] as W;
  s0.dayLabel = "DAY".repeat(35); s0.sessionLabel = "Session".repeat(45);
  s0.items[1].title = "UnbrokenCueName".repeat(35); s0.items[1].presenter = "Presenter".repeat(30); s0.items[2].title = "NextCueTitle".repeat(30);
}
w.__remoteBroadcasts = [];
w.__sessionsRef = sessions;
const held: ((r: Response | null) => void)[] = [];
w.__bheld = held;
const J = (s: number, b: unknown) => new Response(JSON.stringify(b), { status: s });
w.__bmode = cfg.broadcastMode ?? "ok";
w.__sendBroadcast = (d: unknown) => {
  w.__remoteBroadcasts.push(d);
  switch (w.__bmode) {
    case "ok": return Promise.resolve(J(200, { ok: true, broadcast: { id: `b${w.__remoteBroadcasts.length}` } }));
    case "corrupt": return Promise.resolve(new Response("<html>gateway</html>", { status: 200 }));
    case "empty": return Promise.resolve(new Response("", { status: 200 }));
    case "partial": return Promise.resolve(J(200, { ok: true }));
    case "lost": return Promise.resolve(null);
    case "500": return Promise.resolve(J(500, { ok: false }));
    case "403": return Promise.resolve(J(403, { ok: false }));
    case "400": return Promise.resolve(J(400, { ok: false, error: "bad" }));
    case "hangBody": return Promise.resolve(new Response(new ReadableStream({ start() { /* never ends */ } }), { status: 200 }));
    case "hold": return new Promise<Response | null>((resolve) => held.push(resolve));
    default: return new Promise(() => {});
  }
};
// /runs: "queue" answers each read by hand (so a late read can arrive after a newer one); otherwise a fixed mode.
const original = window.fetch;
w.__runsMode = (cfg.runsMode ?? null) as string | null;
w.__runsQ = [] as ((r: Response) => void)[];
w.__runsReads = 0;
window.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
  const url = String(input);
  if (w.__runsMode && url.includes("/api/events/event-1/runs")) {
    w.__runsReads++;
    const m = w.__runsMode as string;
    if (m === "hang") return new Promise<Response>((_, rej) => init?.signal?.addEventListener("abort", () => rej(new DOMException("aborted", "AbortError"))));
    if (m === "no-run-field") return Promise.resolve(J(200, { ok: true, enabled: true }));
    if (m === "null-run") return Promise.resolve(J(200, { ok: true, enabled: true, run: null }));
    if (m === "malformed") return Promise.resolve(J(200, { ok: true, enabled: true, run: {} }));
    if (m === "bad-json") return Promise.resolve(new Response("<html>", { status: 200 }));
    if (m === "500") return Promise.resolve(J(500, { ok: false }));
    if (m === "queue") return new Promise<Response>((resolve) => w.__runsQ.push(resolve));
    return Promise.resolve(J(200, { ok: true, enabled: true, run: { id: m, basis: { kind: "draft" }, startedAt: null } }));
  }
  return original(input, init);
}) as typeof fetch;
// The REAL session-identity primitive decides who is signed in; tests switch account or event the way the app would (the page re-renders), and can unmount the page for real.
if (cfg.userId) setSessionUserId(cfg.userId);
w.__setUser = (id: string | null) => setSessionUserId(id);
function App() {
  const [, bump] = useState(0);
  useEffect(() => { w.__setEvent = (id: string) => { w.__eventId = id; bump((t) => t + 1); }; }, []);
  return <ToastProvider><RemotePage /></ToastProvider>;
}
const root = createRoot(document.getElementById("root")!);
w.__unmount = () => root.unmount();
root.render(<App />);
