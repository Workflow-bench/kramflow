"use client";

import { useMemo, useState } from "react";
import { useEventClock, useEventId, useIsOwner } from "@/lib/event-context";
import { useRovingTabs } from "@/lib/use-roving-tabs";
import { Button } from "@/components/ui/button";
import { useConnectionStatus, useEventStore } from "@/lib/store";
import { useSessions, useSessionsLoading, useSessionsRefreshError } from "@/lib/use-sessions";
import { useReadiness, readCache } from "@/lib/use-readiness";
import { MutationNotices, MutationScope } from "@/components/cue-sheet/mutation-context";
import { useNowMs } from "@/lib/use-now";
import { buildReadinessView } from "@/lib/readiness-view";
import { readUpcomingWindow, timeFocusFor, writeUpcomingWindow } from "@/lib/readiness-time";
import { EventShellHeader } from "@/components/operator/event-shell-header";
import { EmptyState } from "@/components/ui/empty-state";
import { ErrorState } from "@/components/ui/error-state";
import { FormHistoryProvider } from "@/components/readiness/form-history";
import { LoadingState } from "@/components/ui/loading-state";
import { cn } from "@/lib/utils";
import type { Env } from "@/components/readiness/env";
import { OverviewPanel } from "@/components/readiness/overview-panel";
import { RequirementsPanel } from "@/components/readiness/requirements-panel";
import { CrewPanel } from "@/components/readiness/crew-panel";
import { BackstagePanel } from "@/components/readiness/backstage-panel";
import { MediaPanel } from "@/components/readiness/media-panel";
import { EssentialsList, EssentialsPanel } from "@/components/readiness/essentials-panel";
import { ageLabel } from "@/lib/domain/requirements";

type Tab = "overview" | "requirements" | "crew" | "backstage" | "media" | "essentials";
const TABS: { id: Tab; label: string }[] = [
  { id: "overview", label: "Overview" }, { id: "requirements", label: "Requirements" }, { id: "crew", label: "Crew and calls" },
  { id: "backstage", label: "Backstage" }, { id: "media", label: "Media" }, { id: "essentials", label: "Essentials and fallback" },
];

const TAB_IDS = TABS.map((t) => t.id);

export function ReadinessWorkspace() {
  const eventId = useEventId();
  const clock = useEventClock();
  const sessions = useSessions();
  const planLoading = useSessionsLoading();
  const planError = useSessionsRefreshError();
  const { state } = useEventStore();
  const connection = useConnectionStatus();
  const { load, busy, run, refresh, mutations, whenApplied } = useReadiness(eventId);
  const [tab, setTab] = useState<Tab>("overview");
  const isOwner = useIsOwner();
  const [checking, setChecking] = useState<"idle" | "checking" | "checked">("idle");
  const tabKeys = useRovingTabs<Tab>({ ids: TAB_IDS, value: tab, onChange: setTab, domId: (id) => `tab-${id}` });
  const deviceNow = useNowMs(30_000);
  const [windowMinutes, setWindowMinutes] = useState(() => readUpcomingWindow());

  const live = useMemo(() => ({ showId: state.activeSessionId || null, currentOrder: state.progressBySession[state.activeSessionId]?.currentOrder ?? null }), [state.activeSessionId, state.progressBySession]);
  // Time is read against the SERVER's clock as of the last read, not this device's.
  const nowMs = load.kind === "ready" ? deviceNow + load.offsetMs : deviceNow;
  const clockAgeMs = load.kind === "ready" ? Math.max(0, deviceNow - load.fetchedAt) : null;
  const view = useMemo(
    () => (load.kind === "ready" ? buildReadinessView(load.snap, sessions, live, nowMs, timeFocusFor({ state, sessions, tz: clock.timezone, windowMinutes, clockAgeMs: load.refreshError ? null : clockAgeMs })) : null),
    [load, sessions, live, nowMs, state, clock.timezone, windowMinutes, clockAgeMs]
  );

  let body: React.ReactNode;
  if (load.kind === "loading" || (planLoading && sessions.length === 0)) body = <LoadingState title="Loading show readiness…" />;
  else if (load.kind === "disabled") {
    // One short explanation instead of six identical dead ends (the tabs are not shown: there is nothing to move between). Plain language,
    // no database vocabulary. Nothing is shown as required or ready, and the Run screen's automatic cue checks are named as NOT readiness.
    // "Check again" is the same read-only request the screen already makes; it records nothing.
    body = (
      <EmptyState
        title="Show readiness isn't switched on for this event yet"
        body={`${isOwner ? "As the owner, you or whoever runs this KramFlow workspace can switch it on; it is a one-time setup, and your event's other screens keep working meanwhile." : "Ask the event owner or whoever runs this KramFlow workspace to switch it on."} Until then nothing is recorded as required or ready. The automatic cue checks on the Run screen are not readiness.`}
        action={
          <div className="flex flex-col items-center gap-2">
            <Button variant="secondary" size="md" disabled={checking === "checking"} onClick={() => { setChecking("checking"); void refresh().finally(() => setChecking("checked")); }} data-readiness-check-again>{checking === "checking" ? "Checking…" : "Check again"}</Button>
            <p role="status" className="min-h-5 text-console-meta text-muted-2">{checking === "checked" ? "Checked just now. It is still not switched on." : ""}</p>
          </div>
        }
      />
    );
  } else if (load.kind === "refused") {
    body = <ErrorState title="No access" body={load.message} onRetry={() => void refresh()} retryLabel="Check again" />;
  } else if (load.kind === "error") {
    const cached = load.cached ?? readCache(eventId);
    body = (
      <div className="flex flex-col gap-4">
        <ErrorState title={load.message} body="Nothing below is current." onRetry={() => void refresh()} />
        {cached && (
          <section aria-label="Offline copy of the essentials" className="flex flex-col gap-2">
            <h3 className="text-console-md text-primary">Offline copy of the essentials</h3>
            <p className="text-console-meta text-status-orange" data-offline-age>Saved on this device {ageLabel((deviceNow - cached.savedAt) / 60_000)} ago{cached.planVersion !== null ? `, from plan version ${cached.planVersion}` : ""}. It may be out of date.</p>
            <EssentialsList essentials={cached.essentials} assetName={(id) => { const m = cached.media.find((x) => x.id === id); return m ? { name: m.name, version: m.version, url: m.locationUrl } : null; }} />
          </section>
        )}
      </div>
    );
  } else if (view) {
    const env: Env = { eventId, snap: load.snap, view, clock, nowMs, sessions, live, run, whenApplied, refresh, busy };
    body = (
      <>
        {load.refreshError && <p role="status" className="text-console-meta text-status-orange mb-3" data-refresh-error>{load.refreshError}</p>}
        {planError && <p role="status" className="text-console-meta text-status-orange mb-3">{planError}</p>}
        {tab === "overview" && <OverviewPanel env={env} onOpen={(t) => setTab(t)} windowMinutes={windowMinutes} onWindow={(n) => { setWindowMinutes(n); writeUpcomingWindow(n); }} />}
        {tab === "requirements" && <RequirementsPanel env={env} />}
        {tab === "crew" && <CrewPanel env={env} />}
        {tab === "backstage" && <BackstagePanel env={env} />}
        {tab === "media" && <MediaPanel env={env} />}
        {tab === "essentials" && <EssentialsPanel env={env} />}
      </>
    );
  }

  return (
    <FormHistoryProvider>
    <main className="min-h-screen bg-background flex flex-col">
      <EventShellHeader title="Readiness" connectionStatus={connection} />
      <div className="flex-1 w-full max-w-5xl mx-auto px-4 sm:px-6 py-5 flex flex-col gap-5">
        <p className="text-console-meta text-muted-2 max-w-[70ch]">What the show needs, who is accountable, and what a named person has actually confirmed. A booking is not a confirmation, and an old confirmation is not a current one.</p>
        {load.kind !== "disabled" && (<div role="tablist" aria-label="Readiness sections" onKeyDown={tabKeys.onKeyDown} className="flex gap-1 overflow-x-auto border-b border-line-soft -mx-4 px-4 sm:mx-0 sm:px-0">
          {TABS.map((t) => (
            <button
              key={t.id}
              role="tab"
              id={`tab-${t.id}`}
              aria-selected={tab === t.id}
              aria-controls="readiness-panel"
              tabIndex={tabKeys.tabIndexFor(t.id)}
              type="button"
              onClick={() => setTab(t.id)}
              className={cn("shrink-0 px-3 py-2 text-console-sm border-b-2 -mb-px cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent min-h-[2.75rem]", tab === t.id ? "border-accent text-primary" : "border-transparent text-muted hover:text-primary")}
            >
              {t.label}
              {t.id === "overview" && view && view.summary.critical.blocking > 0 ? <span className="ml-1.5 rounded-chip bg-status-red/15 text-status-red px-1.5 text-console-label">{view.summary.critical.blocking}</span> : null}
            </button>
          ))}
        </div>)}
        <MutationScope value={mutations}>
          <MutationNotices />
          <div id="readiness-panel" role={load.kind === "disabled" ? undefined : "tabpanel"} aria-labelledby={load.kind === "disabled" ? undefined : `tab-${tab}`}>{body}</div>
        </MutationScope>
      </div>
    </main>
    </FormHistoryProvider>
  );
}
