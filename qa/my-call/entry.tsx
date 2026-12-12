import "../readiness/fixture";
import { StrictMode, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { ToastProvider } from "@/components/ui/toast";
import { MyCall } from "@/components/readiness/my-call";
import { getSessionUserId } from "@/lib/auth/session-identity";

// A controlled transport for the personal page, laid over the readiness fixture. In `scripted` mode the /me and /briefing reads are answered by hand (held, failed, malformed, or with a
// body that depends on the event asked for); writes still reach the fixture's REAL command logic. Without it, /me is the fixture's real personal-view builder over the in-memory model.
type Call = { n: number; state: string; owed: "accept" | "acknowledge" | null; response?: "accepted" | "declined" | null; issued?: number | null; acked?: number | null; location?: string; role?: string; version?: number };
type Cfg = { briefing?: string; mode?: string; bad?: unknown; scripted?: boolean; long?: boolean; calls?: Call[]; linked?: boolean; changes?: boolean };
const w = window as unknown as Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const cfg = (w.__cfg ?? {}) as Cfg;
const original = window.fetch;
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const now = Date.now();
const LONG = (c: string) => c.repeat(140);
const iso = (n: number) => new Date(now + 600_000 * n).toISOString();
const defaults: Call[] = [{ n: 10, state: "invited", owed: "accept" }];

const body = (event: string) => {
  const calls = (cfg.calls ?? defaults).map((c) => ({ c, role: c.role ?? (cfg.long ? LONG("R") : `Role ${event} #${c.n}`), where: c.location ?? (cfg.long ? LONG("L") : `Stage door ${event} #${c.n}`) }));
  const nexts = calls.map(({ c, role, where }) => ({ assignmentId: id(c.n), requirementId: id(1), role, department: "Stage", callTime: iso(c.n), callLocation: where, releaseTime: null, state: c.state, responseOwed: c.owed, change: cfg.changes ? `Moved: ${cfg.long ? LONG("C") : "now at the loading dock"}` : null }));
  const assignments = calls.map(({ c, where }) => ({ id: id(c.n), eventId: event, requirementId: id(1), label: "Me", personId: id(800), mode: "internal", callTime: iso(c.n), callLocation: where, releaseTime: null, callVersion: c.version ?? 1, invitedAt: iso(-1), response: c.response ?? null, respondedAt: null, issuedVersion: c.issued ?? null, issuedAt: null, acknowledgedVersion: c.acked ?? null, acknowledgedAt: null, version: 1 }));
  return {
    ok: true, enabled: true, userId: getSessionUserId(), serverNow: new Date(now).toISOString(), planVersion: null, linked: cfg.linked !== false,
    next: nexts[0] ?? null, calls: nexts, appearances: [], assignments,
    essentials: cfg.long ? [{ key: "dress", body: LONG("E"), audience: "crew", assetId: null, version: 1, updatedAt: "2026-11-06T10:00:00Z", updatedByName: LONG("N"), asset: null }] : [],
    callChanges: cfg.changes ? Object.fromEntries(nexts.map((n) => [n.assignmentId, { sentence: LONG("S"), reackRequired: true, changes: [cfg.long ? LONG("D") : "Location changed"] }])) : {},
  };
};
type Read = { event: string; resolve: (r: Response) => void; reject: (e: unknown) => void };
const state = { mode: cfg.mode ?? "normal", bad: (cfg.bad ?? null) as unknown, reads: [] as Read[], briefing: (cfg.briefing ?? "ok") as string, briefingReads: 0, holdPost: false, meMode: "normal" as string, meHeld: [] as (() => void)[], meReads: 0, held: [] as (() => void)[], posts: [] as unknown[] };
const J = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status });
w.__my = { state, body, answer: (i: number, status = 200, data: unknown = null) => state.reads[i].resolve(J(data ?? body(state.reads[i].event), status)), releaseMe: () => state.meHeld.splice(0).forEach((f) => f()), releasePost: () => state.held.splice(0).forEach((f) => f()) };
const signalAbort = (init: RequestInit | undefined, reject: (e: unknown) => void) => init?.signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")));

{
  window.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const m = /\/api\/events\/([^/]+)\/(me|briefing)$/.exec(url);
    if (cfg.scripted && m && m[2] === "me") {
      return new Promise<Response>((resolve, reject) => {
        const event = m[1];
        state.reads.push({ event, resolve, reject });
        signalAbort(init, reject);
        switch (state.mode) {
          case "normal": return resolve(J(body(event)));
          case "offline": return reject(new TypeError("offline"));
          case "bad": return resolve(typeof state.bad === "string" ? new Response(state.bad, { status: 200 }) : J(state.bad));
          case "status": return resolve(J({ ok: false }, Number(state.bad)));
          case "hangBody": return resolve(new Response(new ReadableStream({ start(c) { init?.signal?.addEventListener("abort", () => c.error(new DOMException("aborted", "AbortError"))); } }), { status: 200 }));
          default: return; // "hold" and "hang": the answer is given by hand, or never
        }
      });
    }
    if (!cfg.scripted && m && m[2] === "me" && state.meMode !== "normal") { // the REAL personal view over the model, but this read can be held, failed, malformed or refused
      state.meReads++;
      return new Promise<Response>((resolve, reject) => {
        signalAbort(init, reject);
        if (state.meMode === "hold") return void state.meHeld.push(() => resolve(original(input, init) as unknown as Response));
        if (state.meMode === "fail") return reject(new TypeError("offline"));
        if (state.meMode === "bad") return resolve(J({ ok: true, enabled: true }));
        if (state.meMode === "refuse") return resolve(J({ ok: false }, 403));
      });
    }
    if (m && m[2] === "briefing") {
      state.briefingReads++;
      return new Promise<Response>((resolve, reject) => {
        signalAbort(init, reject);
        if (state.briefing === "ok") return resolve(J({ ok: true, available: true, summary: "Nothing changed since you last acknowledged.", items: [] }));
        if (state.briefing === "items") return resolve(J({ ok: true, available: true, summary: cfg.long ? LONG("B") : "Two things changed.", items: [{ name: cfg.long ? LONG("I") : "Cue 4", text: cfg.long ? LONG("T") : "Moved", action: cfg.long ? LONG("A") : "Check it" }] }));
        if (state.briefing === "bad") return resolve(J({ ok: true, summary: 5 }));
        if (state.briefing === "e500") return resolve(J({ ok: false }, 500));
        // "hang": no answer until aborted
      });
    }
    if (cfg.scripted && m === null && /\/readiness$/.test(url) && (init?.method ?? "GET") === "POST") {
      state.posts.push(JSON.parse(String(init?.body)));
      if (state.holdPost) return new Promise<Response>((resolve, reject) => { signalAbort(init, reject); state.held.push(() => resolve(original(input, init) as unknown as Response)); }).then((r) => r);
    }
    return original(input, init);
  }) as typeof fetch;
}

function App() {
  const [event, setEvent] = useState("event-1");
  useEffect(() => { w.__eventId = event; }, [event]);
  w.__eventId = event; // eslint-disable-line react-hooks/immutability -- the page reads the event during render, as the real hook does
  useEffect(() => { w.__setEvent = setEvent; }, []);
  return <ToastProvider><MyCall /></ToastProvider>;
}
createRoot(document.getElementById("root")!).render(<StrictMode><App /></StrictMode>);
