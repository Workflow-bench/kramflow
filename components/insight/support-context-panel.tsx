"use client";

import { useMemo, useState } from "react";
import { WhyDisabled } from "@/components/ui/why-disabled";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { recentOutcomes } from "@/lib/support/outcome-log";
import { useLiveClock } from "@/lib/time-reference/use-live-clock";
import { buildDiagnostics, type DiagnosticsBundle } from "@/lib/support/diagnostics";
import { readableSummary } from "@/lib/support/readable-summary";

// Support summary (KF-267, KF-356): ONE captured, redacted bundle that a person reads in ordinary words first. The same bundle feeds the readable view, the copied and downloaded text, and the
// technical JSON kept for support behind a closed disclosure, so they can never describe different moments. It is a snapshot taken when Preview/Refresh was pressed, not monitoring. Nothing is
// sent anywhere from here (no upload, no telemetry); event content (cue names, notes, contacts) is never in it.
export function SupportContextPanel({ eventId, connection: status, defaultOpen = false }: { eventId: string; connection: "connected" | "reconnecting" | "disconnected"; defaultOpen?: boolean }) {
  const clock = useLiveClock();
  const [bundle, setBundle] = useState<DiagnosticsBundle | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [manual, setManual] = useState(false);
  const make = () => {
    setNote(null);
    setManual(false);
    const conn = status === "connected" ? "connected" : status === "reconnecting" ? "reconnecting" : "offline";
    setBundle(buildDiagnostics({
      build: (process.env.NEXT_PUBLIC_BUILD_ID ?? null) as string | null, userAgent: typeof navigator === "undefined" ? null : navigator.userAgent,
      viewport: typeof window === "undefined" ? null : { w: window.innerWidth, h: window.innerHeight }, online: typeof navigator === "undefined" ? null : navigator.onLine,
      clockOffsetMs: clock?.deviceOffsetMs ?? null, clockHealth: clock?.health ?? null, connection: conn, recent: recentOutcomes().map((o) => ({ ...o })), eventId, planVersion: null, route: typeof location === "undefined" ? null : location.pathname,
    }, Date.now()));
  };
  const summary = useMemo(() => (bundle ? readableSummary(bundle) : null), [bundle]);
  const json = bundle ? JSON.stringify(bundle, null, 2) : "";
  const text = summary?.text ?? "";

  const download = (content: string, type: string, filename: string, done: string) => {
    try {
      const url = URL.createObjectURL(new Blob([content], { type }));
      const a = document.createElement("a");
      a.href = url; a.download = filename; a.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      setManual(false);
      setNote(`${done} Nothing was sent anywhere.`);
    } catch {
      setManual(true);
      setNote("Couldn't save the file. The summary is shown below so you can copy it by hand.");
    }
  };
  const saveText = () => { if (bundle) download(text, "text/plain;charset=utf-8", `kramflow-support-summary-${bundle.reference}.txt`, "Summary saved to your device."); };
  const saveJson = () => { if (bundle) download(json, "application/json", `kramflow-support-${bundle.reference}.json`, "Technical report saved to your device."); };
  const copy = async () => {
    try { await navigator.clipboard.writeText(text); setManual(false); setNote("Summary copied. Nothing was sent anywhere."); } catch { setManual(true); setNote("Couldn't copy automatically. The summary is shown below so you can select it and copy it by hand."); }
  };

  return (
    <details aria-label="Support context" className="mt-4 flex flex-col gap-3 rounded-panel border border-line-soft open:pb-4 [&>*:not(summary)]:mx-4" data-support-context open={defaultOpen || undefined}>
      <summary className="cursor-pointer rounded-panel px-fit-4 py-3 text-console-sm text-primary hover:bg-card-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent [@media(pointer:coarse)]:min-h-11"><h3 className="inline text-console-sm font-medium">Support summary</h3> <span className="text-console-meta text-muted-2">(for help from support; nothing is sent)</span></summary>
      <p className="text-console-sm text-muted">If something goes wrong, you can make a short summary of this browser and connection to share with support. It is made on this device and you read it first. It never includes cue names, notes, names, emails, phone numbers, passwords or tokens, and nothing is sent from here.</p>
      <div className="flex flex-wrap gap-2">
        <Button size="sm" variant="secondary" onClick={make}>{bundle ? "Refresh summary" : "Preview summary"}</Button>
        <Button size="sm" variant="secondary" disabled={!bundle} aria-describedby="why-support" onClick={saveText}>Download summary</Button>
        <Button size="sm" variant="ghost" disabled={!bundle} aria-describedby="why-support" onClick={() => void copy()}>Copy summary</Button>
      </div>
      <WhyDisabled id="why-support" text={!bundle ? "Copy and Download are unavailable: preview the summary first so you can read what it contains." : null} />
      {bundle && summary && (
        <>
          <div role="group" aria-label="Support summary" className="flex flex-col gap-2" data-support-summary>
            <p className="text-console-meta text-muted-2">{summary.snapshotNote}</p>
            <dl className="grid grid-cols-1 gap-x-4 gap-y-2 sm:grid-cols-[minmax(0,14rem)_minmax(0,1fr)] text-console-sm">
              {summary.rows.map((r) => (
                <div key={r.label} className="contents">
                  <dt className="text-muted-2 sm:border-t sm:border-line-soft sm:pt-2">{r.label}</dt>
                  <dd className="min-w-0 text-primary [overflow-wrap:anywhere] sm:border-t sm:border-line-soft sm:pt-2" data-support-row={r.label}>
                    {r.value}
                    {r.label === "Recent actions" && summary.actions.length > 0 && (
                      <ul className="mt-1 flex flex-col gap-0.5 text-console-meta text-muted">{summary.actions.map((a, i) => <li key={i}>{a}</li>)}</ul>
                    )}
                  </dd>
                </div>
              ))}
            </dl>
            <p className="text-console-meta text-muted-2">{summary.connectionNote}</p>
          </div>
          <details className="rounded-control border border-line-soft px-3 py-2" data-support-technical>
            <summary className="cursor-pointer rounded-control py-1 text-console-sm text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent [@media(pointer:coarse)]:min-h-11 [@media(pointer:coarse)]:py-3">Technical details (for support)</summary>
            <div className="mt-2 flex flex-col gap-2">
              <p className="text-console-meta text-muted-2">The same snapshot as a redacted technical report, for support tools. It holds browser and version details and internal codes, and none of your event content.</p>
              <pre tabIndex={0} aria-label="Technical report" className="max-h-72 overflow-auto rounded-control border border-line-soft bg-card p-3 text-console-meta text-primary whitespace-pre-wrap [overflow-wrap:anywhere]">{json}</pre>
              <div><Button size="sm" variant="secondary" onClick={saveJson}>Download technical report (.json)</Button></div>
            </div>
          </details>
          {manual && <Textarea readOnly aria-label="Summary text to copy by hand" value={text} rows={10} onFocus={(e) => e.currentTarget.select()} className="text-console-meta [overflow-wrap:anywhere]" data-support-manual />}
        </>
      )}
      {note && <p role="status" className="text-console-sm text-muted">{note}</p>}
    </details>
  );
}
