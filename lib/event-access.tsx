"use client";

import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { usePathname } from "next/navigation";
import { getRawSessionUserId, subscribeSessionUserId } from "@/lib/auth/session-identity";
import { useAuth } from "@/components/auth/auth-context";
import { confirmsEvent } from "@/lib/event-access-confirm";

// Access withdrawn while an event page stays open (release candidate R2, corrected in R3 for review findings H1-H3).
//
// The event layout's server check runs on a full load only: Next keeps the layout across in-app navigation, so a member whose
// access is removed kept the event's name, show list and controls on screen, and the page kept trying to act. This guard watches
// for a DEFINITIVE refusal of THIS event in THIS context and then hides the private presentation and refuses further writes.
//
// Ownership (H1). Every context gets a generation number that is never reused: a mount (including each Strict Mode setup), a
// change of event, and every change of the signed-in identity (A -> B -> A is three generations; signing out and back in as the
// same account is two). Everything that can withdraw or restore anything (lost, the check slot, a pending re-check, write
// blocking and the store's lookup) belongs to one generation, and every asynchronous continuation checks, before and after each
// await, that its generation is still the live one. A real unmount ends the mount: its checks, timers and fetch observer go
// silent, and its state is removed from the store's lookup without touching any other mount.
//   - The first identity reported after load (unknown -> an account) is the session the server just rendered for: same context.
//   - Any LATER identity change is a new, unverified context: the server-rendered content belonged to the previous session, so it
//     is hidden behind a name-free "checking" view until a bounded read of the event succeeds for the NEW context.
//
// Bounded checks (H2). A check is one read of the event with a deadline over headers and body that ends even if the transport
// ignores the abort. A timeout, network failure or unreadable answer is UNKNOWN, never a refusal, and its late answer is ignored.
// Only the route's own success envelope naming THIS event confirms access (lib/event-access-confirm.ts); any other 2xx body is
// unknown too, so a newly signed-in context stays hidden until its own valid read arrives.
// One check runs at a time per context; a reason to check again that arrives meanwhile (navigation, the tab coming back, the
// periodic tick, a refused request that mentions this event) is remembered and run when the slot frees, so a hung first check
// cannot block a later confirmation. Only the check that holds the slot can release it. This guard only reads; it never re-sends.
//
// Safe notices only (H3). After a confirmed loss the whole event page is hidden and inert, and a name-free "access unavailable"
// view is shown. Content an event page renders straight into <body> goes through <EventPortal>, which renders nothing while
// access is not current (a sweep of <body> would also hide the app's own sign-out question, which renders at body level). A page whose reviewed flow must keep a
// notice (Danger Zone's held request, which may still complete; the page's leave question) wraps just THAT notice in
// <KeepOnAccessLoss when={...}>; it is then moved, still mounted, into the access view, next to Sign out (which asks the shared
// sign-out question). Everything else (event identity, saved values, lists, drafts, dialogs, owner actions) stays mounted but
// hidden, so no uncertainty is thrown away and nothing is refreshed away. An earlier write is never described as cancelled.
//
// The server stays the authority: nothing here grants anything, and no server state is reset or changed to hide anything.

const REFUSED = new Set([401, 403, 404]);
const PROBE_EVERY_MS = 30_000;
export const ACCESS_CHECK_DEADLINE_MS = 10_000;
const PROBE_HEADER = "x-kf-access-probe";

export const ACCESS_WITHDRAWN_MESSAGE = "You no longer have access to this event. Nothing was sent from this page.";

type Identity = string | null | undefined;
type Phase = "current" | "checking" | "lost";
type Owner = { gen: number; eventId: string; userId: Identity; verified: boolean; lost: boolean };

let nextGen = 0;
const mounts = new Map<symbol, { alive: () => boolean; owner: () => Owner }>();

/** For code outside React (the live store): is access to this event withdrawn for a context that is live now? */
export function isEventAccessWithdrawn(eventId: string): boolean {
  const now = getRawSessionUserId();
  for (const m of mounts.values()) {
    if (!m.alive()) continue;
    const o = m.owner();
    if (o.eventId === eventId && o.lost && o.userId === now) return true;
  }
  return false;
}
/** Tests only. */
export function resetEventAccessForTests(): void {
  mounts.clear();
}

type Ctx = { lost: boolean; hidden: boolean; outlet: HTMLElement | null; setKeep: (key: symbol, on: boolean) => void };
const EventAccessContext = createContext<Ctx | null>(null);

export function useEventAccessLost(): boolean {
  return useContext(EventAccessContext)?.lost ?? false;
}

/** For an event page's content rendered straight into <body> (dialogs, menus): nothing is rendered while access is withdrawn or being re-checked. Its owner keeps its state. */
export function EventPortal({ children }: { children: ReactNode }) {
  const hidden = useContext(EventAccessContext)?.hidden ?? false;
  if (hidden || typeof document === "undefined") return null;
  return createPortal(children, document.body);
}

/**
 * Wrap ONLY a reviewed, name-free notice (and its own questions) that must outlive a loss of access while `when` is true.
 * Before a loss it renders where it is. After a confirmed loss it is moved, still mounted, into the access-unavailable view, while
 * the rest of the page is hidden. With `when` false it is hidden with the rest of the page.
 */
export function KeepOnAccessLoss({ when, children }: { when: boolean; children: ReactNode }) {
  const ctx = useContext(EventAccessContext);
  const [key] = useState(() => Symbol("keep"));
  const setKeep = ctx?.setKeep;
  useEffect(() => {
    if (!setKeep) return;
    setKeep(key, when);
    return () => setKeep(key, false);
  }, [setKeep, key, when]);

  // One detached container holds the children for this component's whole life, so moving them never remounts them. The server
  // render and the first client render keep the children in place (no hydration difference); afterwards they live in `host`.
  const [host, setHost] = useState<HTMLDivElement | null>(null);
  const anchor = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    const el = document.createElement("div");
    el.style.display = "contents";
    el.setAttribute("data-access-keep", "");
    setHost(el); // eslint-disable-line react-hooks/set-state-in-effect -- a DOM node can only be created after mount
    return () => el.remove();
  }, []);
  const outside = !!ctx?.lost && when;
  const outlet = ctx?.outlet ?? null;
  useLayoutEffect(() => {
    const t = outside ? outlet : anchor.current;
    if (host && t && host.parentNode !== t) t.appendChild(host);
  }, [host, outside, outlet]);

  return (
    <>
      <span ref={anchor} style={{ display: "contents" }} />
      {host ? createPortal(children, host) : children}
    </>
  );
}

function mentionsEvent(eventId: string, url: string, body: unknown): boolean {
  if (url.includes(eventId)) return true;
  return typeof body === "string" && body.includes(eventId);
}

function sameOriginApi(input: RequestInfo | URL): { url: string } | null {
  try {
    const raw = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    const u = new URL(raw, window.location.href);
    if (u.origin !== window.location.origin || !u.pathname.startsWith("/api/")) return null;
    return { url: u.href };
  } catch {
    return null;
  }
}

function isProbeRequest(input: RequestInfo | URL, init?: RequestInit): boolean {
  const h = init?.headers ?? (typeof Request !== "undefined" && input instanceof Request ? input.headers : undefined);
  if (!h) return false;
  try {
    return new Headers(h).get(PROBE_HEADER) === "1";
  } catch {
    return false;
  }
}

/** One bounded read of the event. The deadline covers headers and body and is a race, so a transport that ignores abort still ends. */
async function checkEvent(f: typeof fetch, eventId: string, ms: number): Promise<"ok" | "refused" | "unknown"> {
  const ctl = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<"unknown">((resolve) => {
    timer = setTimeout(() => { ctl.abort(); resolve("unknown"); }, ms);
  });
  const work = (async (): Promise<"ok" | "refused" | "unknown"> => {
    try {
      const r = await f(`/api/events/${encodeURIComponent(eventId)}`, { cache: "no-store", headers: { [PROBE_HEADER]: "1" }, signal: ctl.signal });
      if (REFUSED.has(r.status)) return "refused";
      if (r.status < 200 || r.status > 299) return "unknown";
      const body: unknown = await r.json().catch(() => null);
      return confirmsEvent(body, eventId) ? "ok" : "unknown"; // R3-F1: a 2xx alone is not a confirmation
    } catch {
      return "unknown"; // no answer: unknown, not a refusal
    }
  })();
  try {
    return await Promise.race([work, deadline]);
  } finally {
    clearTimeout(timer);
  }
}

export function EventAccessProvider({ eventId, children }: { eventId: string; children: ReactNode }) {
  const pathname = usePathname();
  const [view, setView] = useState<{ gen: number; phase: Phase }>({ gen: 0, phase: "current" });
  const [keepers, setKeepers] = useState<Set<symbol>>(() => new Set());
  const [outlet, setOutlet] = useState<HTMLElement | null>(null);

  const owner = useRef<Owner>({ gen: 0, eventId, userId: undefined, verified: true, lost: false });
  const alive = useRef(false);
  const slot = useRef<{ gen: number } | null>(null);
  const again = useRef(false);
  const baseFetch = useRef<typeof fetch | null>(null);
  const eventRef = useRef(eventId);

  const setKeep = useCallback((key: symbol, on: boolean) => {
    setKeepers((s) => {
      if (on === s.has(key)) return s;
      const n = new Set(s);
      if (on) n.add(key);
      else n.delete(key);
      return n;
    });
  }, []);

  const isLive = useCallback((gen: number) => alive.current && owner.current.gen === gen, []);

  const withdraw = useCallback((gen: number) => {
    if (!isLive(gen) || owner.current.lost) return;
    owner.current.lost = true;
    setView({ gen, phase: "lost" });
  }, [isLive]);

  // One bounded read of the event decides, for the context that is live when it is sent AND when it answers.
  const probe = useCallback(async (): Promise<void> => {
    for (;;) {
      const o = owner.current;
      if (!alive.current || o.lost) return;
      if (slot.current && slot.current.gen === o.gen) {
        again.current = true; // a check is already running for this context: run one more when it ends
        return;
      }
      const mine = { gen: o.gen };
      slot.current = mine;
      again.current = false;
      const outcome = await checkEvent(baseFetch.current ?? fetch, o.eventId, ACCESS_CHECK_DEADLINE_MS);
      if (slot.current === mine) slot.current = null; // only the holder releases the slot
      if (!isLive(mine.gen)) return; // an older context, or unmounted: silent
      if (outcome === "refused") {
        withdraw(mine.gen);
        return;
      }
      if (outcome === "ok" && !owner.current.verified) {
        owner.current.verified = true;
        setView({ gen: mine.gen, phase: "current" });
      }
      if (!again.current || owner.current.lost || slot.current !== null) return;
      again.current = false; // a reason to check again arrived meanwhile: check once more now
    }
  }, [isLive, withdraw]);

  // A new context: a never-reused generation, nothing carried over, and a check of its own.
  const begin = useCallback((verified: boolean) => {
    const gen = ++nextGen;
    owner.current = { gen, eventId: eventRef.current, userId: getRawSessionUserId(), verified, lost: false };
    slot.current = null;
    again.current = false;
    setView({ gen, phase: verified ? "current" : "checking" });
    void probe();
  }, [probe]);

  // The mount (each Strict Mode setup is its own), the store's lookup, and the real identity subscription.
  useEffect(() => {
    alive.current = true;
    const me = Symbol("event-access");
    mounts.set(me, { alive: () => alive.current, owner: () => owner.current });
    begin(true); // eslint-disable-line react-hooks/set-state-in-effect -- a mount starts a new context (generation, view) and its first check
    const off = subscribeSessionUserId(() => {
      const now = getRawSessionUserId();
      const o = owner.current;
      if (now === o.userId) return;
      if (o.userId === undefined) {
        // The first identity after load is the session the server rendered for: adopt it, then check.
        o.userId = now;
        void probe();
        return;
      }
      begin(false); // another account, a sign-out, or a new session of the same account: re-establish access first
    });
    return () => {
      alive.current = false;
      off();
      mounts.delete(me);
      slot.current = null;
      again.current = false;
    };
  }, [begin, probe]);

  // Another event in the same provider is a new context (the server rendered it for that event).
  useEffect(() => {
    if (eventRef.current === eventId) return;
    eventRef.current = eventId;
    if (alive.current) begin(true);
  }, [eventId, begin]);

  // Watch this page's own requests. A refusal mentioning this event asks for a check; once withdrawn, any state-changing request
  // for this event is refused here and never reaches the network. A wrapper of an ended mount passes everything through.
  useEffect(() => {
    const original = window.fetch;
    baseFetch.current = original;
    let on = true;
    const wrapped: typeof fetch = async (input, init) => {
      if (!on || !alive.current) return original(input, init);
      const api = sameOriginApi(input);
      const method = (init?.method ?? (input instanceof Request ? input.method : "GET")).toUpperCase();
      const body = init?.body;
      const o = owner.current;
      if (api && method !== "GET" && method !== "HEAD" && o.lost && o.userId === getRawSessionUserId() && mentionsEvent(o.eventId, api.url, body)) {
        return new Response(JSON.stringify({ ok: false, code: "access_withdrawn", error: ACCESS_WITHDRAWN_MESSAGE }), { status: 403, headers: { "content-type": "application/json" } });
      }
      const res = await original(input, init);
      if (on && api && REFUSED.has(res.status) && !isProbeRequest(input, init) && mentionsEvent(o.eventId, api.url, body) && isLive(o.gen) && !owner.current.lost) void probe();
      return res;
    };
    window.fetch = wrapped;
    return () => {
      on = false;
      if (window.fetch === wrapped) window.fetch = original;
      if (baseFetch.current === original) baseFetch.current = null;
    };
  }, [isLive, probe]);

  // Check again on every in-app navigation (the mount already checked once), when the tab comes back, and now and then.
  const lastPath = useRef(pathname);
  useEffect(() => {
    if (lastPath.current === pathname) return;
    lastPath.current = pathname;
    void probe();
  }, [pathname, probe]);
  useEffect(() => {
    const onVisible = () => {
      if (document.visibilityState === "visible") void probe();
    };
    document.addEventListener("visibilitychange", onVisible);
    const t = window.setInterval(() => void probe(), PROBE_EVERY_MS);
    return () => {
      document.removeEventListener("visibilitychange", onVisible);
      window.clearInterval(t);
    };
  }, [probe]);

  const phase: Phase = view.phase;
  const hidden = phase !== "current";
  const lost = phase === "lost";
  const value = useMemo(() => ({ lost, hidden, outlet, setKeep }), [lost, hidden, outlet, setKeep]);
  const keep = keepers.size > 0;

  return (
    <EventAccessContext.Provider value={value}>
      {lost && <AccessUnavailable held={keep} outletRef={setOutlet} />}
      {phase === "checking" && <CheckingAccess onRetry={() => void probe()} />}
      {/* The page stays mounted (its reviewed flows keep their state) but is hidden and inert while access is not current. */}
      <div aria-hidden={hidden ? true : undefined} inert={hidden ? true : undefined} data-event-content={lost ? "withdrawn" : phase === "checking" ? "checking" : "current"} className={hidden ? "hidden" : "contents"}>
        {children}
      </div>
    </EventAccessContext.Provider>
  );
}

// useAuth throws outside an AuthProvider; the access view is also mounted where there is none. Same hook order either way.
function useAuthIfPresent(): ReturnType<typeof useAuth> | null {
  try {
    return useAuth();
  } catch {
    return null;
  }
}

/** Sign out from the access view: the app's own confirmed flow, which first asks the shared question while work is at risk. */
function SignOutButton() {
  const auth = useAuthIfPresent();
  const [pending, setPending] = useState(false);
  const [failed, setFailed] = useState(false);
  const busy = useRef(false);
  if (!auth) return null;
  const run = async () => {
    if (busy.current) return;
    busy.current = true;
    setPending(true);
    setFailed(false);
    let ok = false;
    try { ok = await auth.lock(); } catch { ok = false; }
    busy.current = false;
    setPending(false);
    if (!ok) setFailed(true);
  };
  return (
    <>
      <button type="button" onClick={run} disabled={pending} data-access-signout className="text-console-sm font-medium text-muted underline underline-offset-2 disabled:opacity-60">
        {pending ? "Signing out…" : "Sign out"}
      </button>
      {failed && <span role="alert" className="text-console-sm text-status-red">Couldn&apos;t confirm the sign-out. Whether this browser is still signed in isn&apos;t known. Try again.</span>}
    </>
  );
}

function AccessUnavailable({ held, outletRef }: { held: boolean; outletRef: (el: HTMLElement | null) => void }) {
  return (
    <main className="min-h-screen bg-background flex items-center justify-center px-6" data-access-withdrawn="view">
      <div className="max-w-md flex flex-col gap-3 text-center">
        <h1 className="text-console-lg font-semibold text-primary">You no longer have access to this event</h1>
        {held ? (
          <div role="alert" data-access-withdrawn="banner" className="rounded-panel border border-status-orange/40 bg-status-orange/10 px-3 py-2 text-console-sm text-primary">
            Nothing more is sent from this page. Anything sent before may still have been saved.
          </div>
        ) : (
          <p className="text-console-sm text-muted">
            Your access was removed, or the event is no longer available to you. Nothing more is sent from this page. Anything sent before may still have been saved.
          </p>
        )}
        <div ref={outletRef} className="text-left" data-access-outlet />
        <p className="flex flex-wrap items-center justify-center gap-4">
          <a href="/dashboard" className="text-console-sm font-medium text-accent underline underline-offset-2">Go to your events</a>
          <SignOutButton />
        </p>
      </div>
    </main>
  );
}

function CheckingAccess({ onRetry }: { onRetry: () => void }) {
  return (
    <main className="min-h-screen bg-background flex items-center justify-center px-6" data-access-checking>
      <div className="max-w-md flex flex-col gap-3 text-center">
        <h1 className="text-console-lg font-semibold text-primary">Checking your access to this event…</h1>
        <p className="text-console-sm text-muted">The signed-in account changed. This page is shown again once access is confirmed for this account.</p>
        <p className="flex flex-wrap items-center justify-center gap-4">
          <button type="button" onClick={onRetry} className="text-console-sm font-medium text-accent underline underline-offset-2" data-access-recheck>Check again</button>
          <a href="/dashboard" className="text-console-sm font-medium text-muted underline underline-offset-2">Go to your events</a>
        </p>
      </div>
    </main>
  );
}
