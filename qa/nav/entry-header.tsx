// The REAL shared header (EventShellHeader → EventIdentity, EventNav, AccountMenu, clock, connection) with the real shared event summary
// and the real navigation-preference storage, under a page-shaped <main>. Only the router, the account source and the event reads are
// stand-ins (see build stubs in navigation.mounted.test.ts and fixture.ts).
import "./fixture";
import { useSyncExternalStore } from "react";
import { createRoot } from "react-dom/client";
import { setSessionUserId } from "@/lib/auth/session-identity";
import { EventSummaryProvider } from "@/lib/nav/event-summary";
import { EventShellHeader } from "@/components/operator/event-shell-header";
import { ClockHealth } from "@/components/operator/clock-health";
import { LinkButton } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { ToastProvider } from "@/components/ui/toast";
import { NavigationPrefsPanel } from "@/components/forms/navigation-prefs-panel";

type W = Window & { __cfg: Record<string, any>; __path: string; __setPath: (p: string) => void; __setUser: (id: string | null) => void }; // eslint-disable-line @typescript-eslint/no-explicit-any
const w = window as unknown as W;
const cfg = w.__cfg;
const listeners = new Set<() => void>();
w.__path = cfg.path ?? "/e/event-1/operator/cue-sheet";
w.__setPath = (p) => { w.__path = p; listeners.forEach((f) => f()); };
w.__setUser = (id) => { setSessionUserId(id); };
if (cfg.uid) setSessionUserId(cfg.uid);
if (cfg.stored) for (const [k, v] of Object.entries(cfg.stored as Record<string, string>)) if (localStorage.getItem(k) === null) localStorage.setItem(k, v);
// Storage failure modes for the preference tests: setItem throws (quota), silently keeps nothing, or the whole store is denied.
if (cfg.storage === "throw") Storage.prototype.setItem = () => { throw new DOMException("quota", "QuotaExceededError"); };
if (cfg.storage === "silent") Storage.prototype.setItem = () => {};
if (cfg.storage === "denied") Object.defineProperty(window, "localStorage", { get() { throw new DOMException("denied", "SecurityError"); } });
const usePath = () => useSyncExternalStore((f) => (listeners.add(f), () => listeners.delete(f)), () => w.__path, () => w.__path);

function Page() {
  const path = usePath();
  const rich = !!cfg.rich;
  return (
    <main className="min-h-screen bg-background flex flex-col" key={path}>
      <EventShellHeader
        title={cfg.title ?? "Plan"}
        connectionStatus={cfg.connection ?? "connected"}
        badges={rich ? <Badge tone="orange" className="gap-1.5 whitespace-nowrap">2 connections</Badge> : undefined}
        sessionContext={rich ? <button type="button" className="relative flex min-h-8 max-w-[min(13rem,100%)] sm:max-w-[min(22rem,100%)] items-center gap-1.5 rounded-control border border-line-soft px-2.5 text-console-sm" aria-label="Active session: Day 1 · Morning"><span className="shrink-0 text-console-meta text-muted-2">Active</span><span className="truncate">{cfg.longSession ?? "Day 1 · Morning"}</span></button> : undefined}
        clockSlot={rich ? <ClockHealth showTime /> : undefined}
        actions={rich ? [<LinkButton key="r" href="/e/event-1/rehearsal" variant="warning" size="sm" className="rounded-full" aria-label="Open rehearsal"><span>Rehearse</span></LinkButton>] : undefined}
      />
      <div id="workspace-body" className="flex-1 px-6 py-6" style={{ minHeight: 900 }}>
        <h2>Workspace content</h2>
        <button id="first-control" type="button">First control</button>
        {cfg.panel === "prefs" && <NavigationPrefsPanel />}
      </div>
    </main>
  );
}
createRoot(document.getElementById("root")!).render(<ToastProvider><EventSummaryProvider><Page /></EventSummaryProvider></ToastProvider>);
