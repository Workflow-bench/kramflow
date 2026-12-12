"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { useEventId } from "@/lib/event-context";
import { useAuth } from "@/components/auth/auth-context";

// One validated read of "which event is this" per event and signed-in person, shared by every page's header. It used to be fetched
// again (twice: the list AND the current event) by each remount of EventIdentity, so every route change flashed an ellipsis and a
// failed read was swallowed. Here the current event is read once; the list of other events only when the switcher is opened; both are
// keyed by event id and account, so a different event or person never shows the previous one's name, and a failed read is an
// explicit, retryable state instead of an endless "…".
export interface EventMeta { id: string; name: string; date: string | null; venue: string | null; createdAt: string | null }
export type Load<T> = { status: "loading" } | { status: "ready"; value: T } | { status: "error" };

interface Value {
  current: Load<EventMeta>;
  list: Load<EventMeta[]>;
  retryCurrent(): void;
  /** Read the current event again WITHOUT blanking what is shown (a confirmed rename or date change). A failed read leaves the old value in place. */
  refreshCurrent(): void;
  loadList(): void;
}
const FALLBACK: Value = { current: { status: "loading" }, list: { status: "loading" }, retryCurrent() {}, refreshCurrent() {}, loadList() {} };
const Ctx = createContext<Value>(FALLBACK);

const str = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : null);
export function toMeta(raw: unknown): EventMeta | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  const id = str(r.id), name = str(r.name);
  if (!id || !name) return null;
  return { id, name, date: str(r.event_date), venue: str(r.venue), createdAt: str(r.created_at) };
}

type Keyed<T> = { key: string; load: Load<T> };
const loadingFor = <T,>(s: Keyed<T> | null, key: string): Load<T> => (s && s.key === key ? s.load : { status: "loading" });

export function EventSummaryProvider({ children }: { children: React.ReactNode }) {
  const eventId = useEventId();
  const { identity } = useAuth();
  const userId = identity?.id ?? "";
  const key = `${eventId}|${userId}`;
  const [current, setCurrent] = useState<Keyed<EventMeta> | null>(null);
  const [list, setList] = useState<Keyed<EventMeta[]> | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [quiet, setQuiet] = useState(0); // a refresh that keeps the current value on screen until the new one is read
  const [listWanted, setListWanted] = useState<string | null>(null);
  const [listAttempt, setListAttempt] = useState(0);
  // Wait for the account to be known so a read is never attributed to the wrong person; but if the sign-in lookup is slow or fails, read anyway
  // after a short grace period rather than leaving the header on "Loading" for good.
  const [graceOver, setGraceOver] = useState(false);
  useEffect(() => {
    const t = setTimeout(() => setGraceOver(true), 3000);
    return () => clearTimeout(t);
  }, []);
  const mayRead = !!userId || graceOver;
  const quietRef = useRef(false);

  useEffect(() => {
    if (!mayRead) return;
    const ctl = new AbortController();
    const wasQuiet = quietRef.current; // consumed: only the run that asked for it is quiet
    quietRef.current = false;
    fetch(`/api/events/${encodeURIComponent(eventId)}`, { signal: ctl.signal, cache: "no-store" })
      .then(async (res) => {
        const body = (await res.json().catch(() => null)) as { ok?: unknown; event?: unknown } | null;
        const meta = res.ok && body?.ok !== false ? toMeta(body?.event) : null;
        if (!meta || meta.id !== eventId) { if (!wasQuiet) setCurrent({ key, load: { status: "error" } }); return; }
        setCurrent({ key, load: { status: "ready", value: meta } });
      })
      .catch((e) => { if (!ctl.signal.aborted && (e as Error)?.name !== "AbortError" && !wasQuiet) setCurrent({ key, load: { status: "error" } }); });
    return () => ctl.abort();
  }, [eventId, mayRead, key, attempt, quiet]);

  useEffect(() => {
    if (!mayRead || listWanted !== key) return;
    const ctl = new AbortController();
    fetch("/api/events", { signal: ctl.signal, cache: "no-store" })
      .then(async (res) => {
        const body = (await res.json().catch(() => null)) as { ok?: unknown; events?: unknown } | null;
        if (!res.ok || !Array.isArray(body?.events)) throw new Error("bad");
        const events = (body!.events as unknown[]).map(toMeta).filter((e): e is EventMeta => !!e);
        setList({ key, load: { status: "ready", value: events } });
      })
      .catch((e) => { if (!ctl.signal.aborted && (e as Error)?.name !== "AbortError") setList({ key, load: { status: "error" } }); });
    return () => ctl.abort();
  }, [listWanted, key, mayRead, listAttempt]);

  const retryCurrent = useCallback(() => { quietRef.current = false; setCurrent(null); setAttempt((n) => n + 1); }, []);
  const refreshCurrent = useCallback(() => { quietRef.current = true; setQuiet((n) => n + 1); }, []);
  const loadList = useCallback(() => {
    // Already read for this event and person, or a read is in flight: nothing to do. Only a failed read is tried again.
    if (listWanted === key && (!list || list.key !== key || list.load.status === "ready")) return;
    setListWanted(key);
    setList(null);
    setListAttempt((n) => n + 1);
  }, [key, list, listWanted]);

  const value = useMemo<Value>(
    () => ({ current: loadingFor(current, key), list: loadingFor(list, key), retryCurrent, refreshCurrent, loadList }),
    [current, list, key, retryCurrent, refreshCurrent, loadList]
  );
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useEventSummary(): Value {
  return useContext(Ctx);
}

/** Short, authorized text that tells same-named events apart: date and venue when the event has them, else when it was created. Never invented. */
export function eventDetail(e: EventMeta, namesTaken: number): string | null {
  const when = e.date ? fmtDate(e.date) : null;
  const parts = [when, e.venue].filter(Boolean) as string[];
  if (parts.length) return parts.join(" · ");
  if (namesTaken > 1 && e.createdAt) {
    const c = fmtDate(e.createdAt);
    return c ? `Created ${c}` : null;
  }
  return null;
}
function fmtDate(v: string): string | null {
  const d = /^\d{4}-\d{2}-\d{2}$/.test(v) ? new Date(`${v}T00:00:00Z`) : new Date(v);
  return Number.isNaN(d.getTime()) ? null : d.toLocaleDateString(undefined, { timeZone: "UTC", year: "numeric", month: "short", day: "numeric" });
}
