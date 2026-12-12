"use client";

import { useEffect, useRef, useState } from "react";
import { boundedRead } from "@/lib/bounded-read";
import { getSessionUserId } from "@/lib/auth/session-identity";
import { setKnownRunId } from "@/lib/store";

// The run a stand-alone surface (Remote on its own device) is driving (Remote R07). It reads the SAME contract the Run card reads (GET /runs), bounded and validated, bound to this event and
// signed-in account, and feeds only a validated id to the store's existing run fence (setKnownRunId). Three outcomes are kept apart: "not installed or no run" (nothing to send, by design),
// "known" (a validated id), and "unknown" (a failed, hung or malformed read: the last validated id, if any, stays; none is ever invented and failure is never treated as "disabled").
export type RunIdentity =
  | { status: "reading" }
  | { status: "disabled" }
  | { status: "none" }
  | { status: "known"; runId: string }
  /** A failed, hung or malformed read. `runId` is the last id THIS event and account confirmed, if any: commands must keep carrying it; with none there is no trusted fence. */
  | { status: "unknown"; why: string; runId: string | null };

/** Run-dependent commands (Next, Previous, Hold, Finish, Jump) may be sent only with a trusted fence: a validated run id, or an explicit validated "not installed / no run". Reading and unknown-without-id are NOT trusted. */
export function runFenceTrusted(r: RunIdentity): boolean {
  return r.status === "disabled" || r.status === "none" || r.status === "known" || (r.status === "unknown" && r.runId !== null);
}

export function parseRuns(json: unknown): { enabled: false } | { enabled: true; runId: string | null } | null {
  if (!json || typeof json !== "object" || Array.isArray(json)) return null;
  const j = json as { ok?: unknown; enabled?: unknown; run?: unknown };
  if (j.ok !== true || typeof j.enabled !== "boolean") return null;
  if (!j.enabled) return { enabled: false };
  // GET /runs always states `run`: null means a VERIFIED no run. A missing field is a truncated or malformed answer, never proof of legacy/no-run mode.
  if (!("run" in j) || j.run === undefined) return null;
  if (j.run === null) return { enabled: true, runId: null };
  const id = typeof j.run === "object" && !Array.isArray(j.run) ? (j.run as { id?: unknown }).id : undefined;
  return typeof id === "string" && id.length > 0 ? { enabled: true, runId: id } : null;
}

export function useRunIdentity(eventId: string, intervalMs = 15_000): RunIdentity & { retry: () => void } {
  const [held, setHeld] = useState<{ key: string; v: RunIdentity }>({ key: "", v: { status: "reading" } });
  const user = getSessionUserId();
  const key = `${eventId}|${user ?? ""}`;
  const readRef = useRef<() => void>(() => {});
  useEffect(() => {
    let live = true;
    let seq = 0;
    // A new event or account starts with NO trust: the previous context's id is forgotten here, in the store's fence too.
    setKnownRunId(eventId, null);
    // A failed read never grants the legacy fallback: with a last confirmed id of THIS context it stays "unknown" carrying that id; after a validated "not installed / no run" the screen keeps that
    // (it was proven for this context and the server still enforces everything); with nothing proven it stays untrusted.
    const fail = (why: string) => setHeld((h) => {
      const prev = h.key === key ? h.v : null;
      if (prev && (prev.status === "disabled" || prev.status === "none")) return h;
      return { key, v: { status: "unknown", why, runId: prev ? (prev.status === "known" ? prev.runId : prev.status === "unknown" ? prev.runId : null) : null } };
    });
    async function read() {
      const mine = ++seq;
      const current = () => live && mine === seq && getSessionUserId() === user;
      try {
        const res = await boundedRead(`/api/events/${encodeURIComponent(eventId)}/runs`);
        if (!current()) return;
        const p = res.ok ? parseRuns(res.json) : null;
        if (!p) return fail(res.ok ? "The run answer was not in a form this page can use." : `The server answered ${res.status}.`);
        if (!p.enabled) { setKnownRunId(eventId, null); return setHeld({ key, v: { status: "disabled" } }); }
        setKnownRunId(eventId, p.runId);
        setHeld({ key, v: p.runId ? { status: "known", runId: p.runId } : { status: "none" } });
      } catch (e) {
        if (current()) fail(e instanceof DOMException && e.name === "AbortError" ? "The run read took too long." : "The run could not be read.");
      }
    }
    readRef.current = () => void read();
    void read();
    const t = setInterval(() => { if (document.visibilityState === "visible") void read(); }, intervalMs);
    return () => { live = false; seq++; clearInterval(t); };
  }, [eventId, user, key, intervalMs]);
  const v: RunIdentity = held.key === key ? held.v : { status: "reading" };
  return { ...v, retry: () => readRef.current() };
}
