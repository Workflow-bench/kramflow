"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useNavPrefs } from "@/lib/nav/use-nav-prefs";
import { useScopedOwner } from "@/lib/forms/use-scoped-owner";
import { boundedRead } from "@/lib/bounded-read";
import { CHAT_KINDS, parseChatPreview, sampleText, technicalText, type ChatBundle, type ChatChannel, type ChatKind, type ChatPreview } from "@/lib/integrations/chat-preview";

// Settings 09: the working state of Chat updates, held by the Settings PAGE above the section switcher (like Device control), so the chosen example and channel survive browsing sections and an opened preview is not re-fetched by
// a tab switch. It is READ-ONLY: there is nothing to save, nothing to leave unsaved and nothing is ever sent, queued or stored; the only requests are reads of the preview. Scoped to EVENT + ACCOUNT + a never-reused generation:
// switching event or account (or A -> B -> A) starts from nothing, no earlier context's preview is visible while the new read is pending, and a late answer or clipboard completion of an older context is silent.
//   reads      one at a time, bounded over headers AND body (it ends even if the transport ignores abort), strictly validated (chat-preview.ts). A first read that fails is an error; a failed refresh keeps the SAME context's last
//              good preview, marked stale with its own capture time. A definite 401/403/event-404 clears the preview and every notice.
//   copy       from the captured snapshot and the exact selected channel, awaited; a refused or unavailable clipboard gives the same text to copy by hand. Copy is not Send.
export const CHAT_PREFIX = "chat";
const READ_MS = 15_000;
export type ChatFailure = { kind: "denied" | "missing" | "unavailable" | "invalid" | "unexpected"; message: string };
type CopyState = { target: "text" | "tech"; status: "copied" | "failed"; fallback: string | null };
interface S {
  gen: number; load: "loading" | "ready" | "failed"; failure: ChatFailure | null; preview: ChatPreview | null; stale: string | null; conflict: string | null; busy: boolean; readRev: number; seq: number;
  kind: ChatKind; channel: ChatChannel; copy: CopyState | null; refreshing: boolean;
}
const blank = (gen: number): S => ({ gen, load: "loading", failure: null, preview: null, stale: null, conflict: null, busy: false, readRev: 0, seq: 0, kind: CHAT_KINDS[0].kind, channel: "slack", copy: null, refreshing: false });
const DENIED = "Access withdrawn. Your access to this event can no longer be confirmed, so no preview is shown.";
const at = (ms: number) => new Date(ms).toLocaleTimeString();

export interface ChatUpdatesApi {
  load: S["load"]; failure: ChatFailure | null; preview: ChatPreview | null; stale: string | null; conflict: string | null; busy: boolean; refreshing: boolean;
  kind: ChatKind; channel: ChatChannel; bundle: ChatBundle | null; copy: CopyState | null; announce: string;
  activate: () => void; refresh: () => void; setKind: (k: ChatKind) => void; setChannel: (c: ChatChannel) => void; copyText: (target: "text" | "tech") => Promise<void>; discardAll: () => void;
}

export function useChatUpdates(eventId: string): ChatUpdatesApi {
  const { userId } = useNavPrefs();
  const scopeKey = userId ? `${CHAT_PREFIX}|${eventId}|${userId}` : "";
  const { gen, genRef } = useScopedOwner(scopeKey);
  const [s, setS] = useState<S>(() => blank(gen));
  if (s.gen !== gen) setS(blank(gen)); // a new context starts from nothing, in the same render
  const ref = useRef(s);
  useEffect(() => { ref.current = s; });
  const [wanted, setWanted] = useState(false);
  const activate = useCallback(() => setWanted(true), []);
  const inFlight = useRef(false);
  const mounted = useRef(true);
  // Copy ownership: every copy attempt gets a never-reused number; a selection change, a newer copy, a refresh, a discard or an unmount advances it, so only the newest attempt of the current selection may show a result.
  const attemptRef = useRef(0);
  const selRef = useRef({ kind: s.kind, channel: s.channel });
  useEffect(() => { selRef.current = { kind: s.kind, channel: s.channel }; }, [s.kind, s.channel, s.gen]);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; attemptRef.current++; }; }, []);

  useEffect(() => {
    if (!userId || !wanted) return;
    let live = true;
    const mine = gen;
    const origin = typeof window !== "undefined" && /^https?:$/.test(window.location.protocol) ? window.location.origin : undefined;
    inFlight.current = true;
    const ok = () => live && genRef.current === mine;
    const fail = (failure: ChatFailure) => setS((h) => {
      if (h.gen !== mine) return h;
      if (h.preview) return { ...h, busy: false, refreshing: false, stale: `${failure.message} Showing the preview captured at ${at(h.preview.capturedAtMs)}; it may not be current.` };
      return { ...h, busy: false, refreshing: false, load: "failed", failure };
    });
    const cleared = (failure: ChatFailure) => setS((h) => (h.gen !== mine ? h : { ...h, busy: false, refreshing: false, load: "failed", failure, preview: null, stale: null, conflict: null, copy: null, seq: h.seq + 1 }));
    boundedRead(`/api/events/${encodeURIComponent(eventId)}/updates`, READ_MS).then((r) => {
      if (!ok()) { if (live && genRef.current === mine) inFlight.current = false; return; }
      inFlight.current = false;
      if (r.status === 401 || r.status === 403) return cleared({ kind: "denied", message: DENIED });
      if (r.status === 404) return cleared({ kind: "missing", message: "This event couldn't be found. It may no longer exist." });
      if (!r.ok) return fail({ kind: "unavailable", message: "The preview couldn't be read. That doesn't mean anything was sent; this page never sends anything." });
      const p = parseChatPreview(r.json, eventId, origin);
      if (p.kind === "invalid") return fail({ kind: "invalid", message: "The answer was incomplete or didn't match what this page expects, so nothing is shown from it." });
      // Explicit incompatible capability evidence is NOT a transient failure. After a good preview the earlier OFF/unsupported claims must not stay on screen, so the page enters an UNCONFIRMED state: the sample text is kept but visibly
      // separated from any capability claim, the copy result is cleared and pending copies are fenced (seq). A failed FIRST read has no preview, so it shows the plain error. Read-only Try again recovers.
      if (p.kind === "unexpected" && ok()) {
        const note = `${p.why} This page can't confirm or use that, so it shows no delivery state. Nothing is sent from here.`;
        setS((h) => (h.gen !== mine ? h : h.preview ? { ...h, busy: false, refreshing: false, conflict: p.why, stale: `${note} The sample below was captured at ${at(h.preview.capturedAtMs)}.`, copy: null, seq: h.seq + 1 } : { ...h, busy: false, refreshing: false, load: "failed", failure: { kind: "unexpected", message: note } }));
        return;
      }
      if (p.kind === "unexpected") return fail({ kind: "unexpected", message: `${p.why} This page can't confirm or use that, so it shows no delivery state. Nothing is sent from here.` });
      setS((h) => (h.gen === mine ? { ...h, busy: false, refreshing: false, load: "ready", failure: null, preview: p.preview, stale: null, conflict: null, copy: null, seq: h.seq + 1 } : h));
    }).catch(() => { if (ok()) { inFlight.current = false; fail({ kind: "unavailable", message: "The preview took too long to read or the connection failed. That doesn't mean anything was sent." }); } });
    return () => { live = false; inFlight.current = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- genRef is a ref; reads are keyed by the owner generation and the revision counter
  }, [eventId, userId, wanted, gen, s.readRev]);

  const refresh = useCallback(() => { if (inFlight.current) return; attemptRef.current++; setS((h) => (h.busy ? h : { ...h, busy: true, refreshing: true, readRev: h.readRev + 1, ...(h.load === "failed" ? { load: "loading" as const, failure: null } : {}) })); }, []);
  const bundle = s.preview ? s.preview.bundles.find((b) => b.kind === s.kind) ?? null : null;
  const setKind = useCallback((k: ChatKind) => { if (selRef.current.kind !== k) { selRef.current = { ...selRef.current, kind: k }; attemptRef.current++; } setS((h) => (h.kind === k ? h : { ...h, kind: k, copy: null })); }, []);
  const setChannel = useCallback((c: ChatChannel) => { if (selRef.current.channel !== c) { selRef.current = { ...selRef.current, channel: c }; attemptRef.current++; } setS((h) => (h.channel === c ? h : { ...h, channel: c, copy: null })); }, []);

  const copyText = useCallback(async (target: "text" | "tech") => {
    const cur = ref.current;
    const b = cur.preview?.bundles.find((x) => x.kind === cur.kind);
    if (!b || !b.available) return;
    const mine = gen, seq = cur.seq, kind = cur.kind, channel = cur.channel, attempt = ++attemptRef.current;
    const text = target === "text" ? sampleText(b) : technicalText(b, cur.channel); // frozen now, from the captured snapshot and the exact selected channel
    let done = false;
    try { await navigator.clipboard.writeText(text); done = true; } catch { done = false; }
    // An older context, snapshot, selection or copy attempt never updates a newer view. The clipboard write itself may already have happened and cannot be cancelled; only the on-screen claim is suppressed.
    if (!mounted.current || attemptRef.current !== attempt || genRef.current !== mine || ref.current.gen !== mine || ref.current.seq !== seq || ref.current.kind !== kind || ref.current.channel !== channel) return;
    setS((h) => (h.gen !== mine || h.seq !== seq || h.kind !== kind || h.channel !== channel ? h : { ...h, copy: { target, status: done ? "copied" : "failed", fallback: done ? null : text } }));
  }, [gen, genRef]);

  const discardAll = useCallback(() => { attemptRef.current++; setS((h) => ({ ...h, copy: null })); }, []);
  // ONE polite status region. Failures and a stale notice are shown (and announced) by their own visible alert/status, so they are not repeated here.
  const announce = s.copy?.status === "copied" ? `${s.copy.target === "text" ? "Sample text" : "Technical payload"} copied. Nothing was sent.`
    : s.copy?.status === "failed" ? "Copy didn't work. The text is shown below to select and copy yourself." : s.refreshing ? "Reading the preview again." : s.load === "ready" && !s.stale ? "Preview ready." : s.load === "loading" ? "Loading the preview." : "";
  return { load: s.load, failure: s.failure, preview: s.preview, stale: s.stale, conflict: s.conflict, busy: s.busy, refreshing: s.refreshing, kind: s.kind, channel: s.channel, bundle, copy: s.copy, announce, activate, refresh, setKind, setChannel, copyText, discardAll };
}
