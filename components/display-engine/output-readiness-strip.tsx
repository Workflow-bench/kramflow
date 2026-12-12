"use client";

import { cn } from "@/lib/utils";
import { freshnessOf } from "@/lib/output-status";
import { useNowMs } from "@/lib/use-now";
import type { OutputReadiness } from "@/lib/output-readiness";

// Accountable readiness on the Green Room and Presenter screens (KF-196). It shows only what the server projected for this screen and audience, in fixed
// words, and it never shows "ready" unless the data is current: a lost connection, an old update, a missing install or a failed read all say so instead.
// It reads nothing else and sends nothing. The legacy speaker-ready toggle is a different signal and is not shown or used here.
const TONE: Record<string, string> = { ready: "text-status-green", overridden: "text-status-orange", assigned: "text-muted", flagged: "text-status-red", unknown: "text-status-red", stale: "text-status-orange", needed: "text-status-orange", short: "text-status-orange", none: "text-muted-2" };

export function OutputReadinessStrip({ readiness, connectionStatus, lastUpdatedAt }: { readiness: OutputReadiness | null; connectionStatus: "connected" | "reconnecting" | "disconnected"; lastUpdatedAt: number | null }) {
  const now = useNowMs(5_000); // age is judged against a clock that keeps moving, so a screen that stops updating turns 'not current' by itself
  // A public link gets no readiness detail at all, so there is nothing to say and nothing that could be mistaken for "ready".
  if (!readiness || readiness.status === "restricted") return null;
  const box = "rounded-panel border border-line-soft px-5 py-4 flex flex-col gap-2";
  if (readiness.status === "not-installed") return <section aria-label="Readiness" data-output-readiness="not-installed" className={box}><p className="text-body text-muted">Readiness is not recorded on this system, so nothing here is confirmed.</p></section>;
  if (readiness.status === "unavailable") return <section aria-label="Readiness" data-output-readiness="unavailable" className={box}><p role="status" className="text-body text-status-orange">Readiness could not be read. Do not assume anything is ready.</p></section>;
  const fresh = freshnessOf(connectionStatus, lastUpdatedAt, now);
  if (fresh.state !== "fresh") {
    return <section aria-label="Readiness" data-output-readiness="not-current" className={box}><p role="status" className="text-body text-status-orange">Readiness is not current. {fresh.text} Confirm with the crew.</p></section>;
  }
  if (readiness.cues.length === 0) return <section aria-label="Readiness" data-output-readiness="no-cues" className={box}><p className="text-body text-muted">No current or next cue to show readiness for.</p></section>;
  return (
    <section aria-label="Readiness" data-output-readiness="ok" className={box}>
      {readiness.cues.map((c) => (
        <div key={c.cueId} data-cue={c.cueId} data-state={c.rollup} className="flex flex-col gap-1">
          <p className="text-body text-primary"><span className="text-caption uppercase tracking-wide text-muted-2">{c.role === "current" ? "Now" : "Next"}</span> {c.title}: <strong className={cn(TONE[c.rollup])}>{c.rollupLabel}</strong></p>
          {c.items.length > 0 && (
            <ul className="flex flex-col gap-0.5 text-caption text-muted">
              {c.items.map((i, k) => (
                <li key={`${i.title}-${k}`} data-item-state={i.state}>
                  {i.title}: <span className={cn(TONE[i.state])}>{i.label}</span>
                  {i.steps && <span className="text-muted-2"> · {i.steps.map((s) => `${s.label} ${s.state === "done" ? "done" : s.state === "stale" ? "out of date" : s.state === "flagged" ? "flagged" : "not done"}`).join(", ")}</span>}
                </li>
              ))}
              {c.hidden > 0 && <li className="text-muted-2">and {c.hidden} more</li>}
            </ul>
          )}
        </div>
      ))}
      {readiness.general.length > 0 && (
        <div data-general className="flex flex-col gap-0.5 border-t border-line-soft pt-2">
          <p className="text-caption uppercase tracking-wide text-muted-2">Whole show and event (counted in the states above)</p>
          <ul className="flex flex-col gap-0.5 text-caption text-muted">
            {readiness.general.map((i, k) => (<li key={`${i.title}-${k}`} data-item-state={i.state}>{i.title}: <span className={cn(TONE[i.state])}>{i.label}</span></li>))}
            {readiness.generalHidden > 0 && <li className="text-muted-2">and {readiness.generalHidden} more</li>}
          </ul>
        </div>
      )}
    </section>
  );
}
