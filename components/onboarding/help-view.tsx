"use client";

import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { ASSIST_COPY, BOUNDARIES, REHEARSAL_STEPS, ROLE_INTROS, type OnboardingRole } from "@/lib/onboarding/content";
import { missingRequired, readHeaderRow, sampleCsv, sampleSheetCells, suggestMapping } from "@/lib/onboarding/mapping-help";
import { runScenario, SAMPLE_PLAN, type Scenario } from "@/lib/onboarding/demo";

type Tab = "start" | "bring" | "limits" | "rehearse";
const TABS: { id: Tab; label: string }[] = [{ id: "start", label: "Try it" }, { id: "bring", label: "Bring a plan in" }, { id: "rehearse", label: "Rehearse first" }, { id: "limits", label: "What it does and doesn't do" }];
const SCENARIOS: { id: Scenario; label: string }[] = [{ id: "missing-presenter", label: "A presenter is missing" }, { id: "late-asset", label: "A file is late" }, { id: "cue-change", label: "A cue changes" }];
const ROLES: { id: OnboardingRole; label: string }[] = [{ id: "caller", label: "I call the show" }, { id: "crew", label: "I'm crew" }, { id: "admin", label: "I produce or administer" }];

// Help (KF-006/007/008/354/355): a runnable example that touches nothing, a short introduction for your role, how to bring a plan in with a synthetic sample and mapping help, what to
// rehearse first, and the honest limits. Nothing here writes to the event, seeds a demo or contacts anyone.
export function HelpView({ eventId, initialRole = "admin" }: { eventId: string; initialRole?: OnboardingRole }) {
  const [tab, setTab] = useState<Tab>("start");
  const [role, setRole] = useState<OnboardingRole>(initialRole);
  const [scenario, setScenario] = useState<Scenario>("missing-presenter");
  const [headers, setHeaders] = useState("");
  const [note, setNote] = useState<string | null>(null);
  const out = runScenario(scenario);
  const row = readHeaderRow(headers);
  const sugg = headers.trim() && row.ok ? suggestMapping(row.headers) : [];
  const intro = ROLE_INTROS[role];
  const base = `/e/${encodeURIComponent(eventId)}`;
  const download = (name: string, blob: Blob) => { const url = URL.createObjectURL(blob); const a = document.createElement("a"); a.href = url; a.download = name; a.click(); setTimeout(() => URL.revokeObjectURL(url), 1000); setNote(`Saved ${name} to your device. Nothing was sent anywhere.`); };
  const copy = async (text: string) => { try { await navigator.clipboard.writeText(text); setNote("Copied. Nothing was sent."); } catch { setNote("Couldn't copy automatically. Select the text and copy it."); } };
  const sampleXlsx = async () => {
    const XLSX = await import("xlsx");
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(sampleSheetCells()), "Sample");
    download("kramflow-sample-cue-sheet.xlsx", new Blob([XLSX.write(wb, { type: "array", bookType: "xlsx" })], { type: "application/octet-stream" }));
  };
  return (
    <div className="mx-auto w-full min-w-0 max-w-4xl px-4 py-6 sm:px-6 flex flex-col gap-5 [&_p]:[overflow-wrap:anywhere]" data-help>
      <div role="group" aria-label="Help topics" className="flex flex-wrap gap-2">
        {TABS.map((t) => <Button key={t.id} type="button" size="sm" variant={tab === t.id ? "secondary" : "ghost"} aria-pressed={tab === t.id} onClick={() => { setTab(t.id); setNote(null); }} className="rounded-full h-auto min-h-8 max-w-full whitespace-normal py-1 text-left [overflow-wrap:anywhere]">{t.label}</Button>)}
      </div>

      {tab === "start" && (
        <section aria-label="Try it" className="flex flex-col gap-4">
          <p className="text-console-sm text-muted">A short example on a built-in sample plan. It runs in this page only: no event is created or changed, and nothing is sent.</p>
          <ol className="grid gap-1 rounded-control border border-line-soft p-3 text-console-sm text-primary sm:grid-cols-2" aria-label="The sample plan">{SAMPLE_PLAN.map((c) => <li key={c.id} className="[overflow-wrap:anywhere]">{c.start} · {c.name} ({c.minutes} min){c.fixedStart ? " · fixed start" : ""}{!c.presenter ? " · no presenter" : ""}{c.mediaApproved === false ? " · file not approved" : ""}</li>)}</ol>
          <div role="group" aria-label="Situation" className="flex flex-wrap gap-2">{SCENARIOS.map((s) => <Button key={s.id} type="button" size="sm" variant={scenario === s.id ? "secondary" : "ghost"} aria-pressed={scenario === s.id} onClick={() => setScenario(s.id)} className="h-auto min-h-8 max-w-full whitespace-normal py-1 text-left [overflow-wrap:anywhere]">{s.label}</Button>)}</div>
          <div data-demo-outcome className="flex flex-col gap-2 text-console-sm text-muted">
            <p className="text-console-md text-primary">{out.headline}</p>
            <ul className="list-disc pl-5">{out.effects.map((e, i) => <li key={i}>{e}</li>)}</ul>
            <p><span className="text-primary">Who resolves it.</span> {out.whoResolves}</p>
            <p><span className="text-primary">Next step.</span> {out.nextStep}</p>
            <p className="text-console-meta text-muted-2">{out.limits}</p>
          </div>
          <div role="group" aria-label="Your role" className="mt-2 flex flex-wrap gap-2">{ROLES.map((r) => <Button key={r.id} type="button" size="sm" variant={role === r.id ? "secondary" : "ghost"} aria-pressed={role === r.id} onClick={() => setRole(r.id)} className="h-auto min-h-8 max-w-full whitespace-normal py-1 text-left [overflow-wrap:anywhere]">{r.label}</Button>)}</div>
          <div data-role-intro={role} className="text-console-sm text-muted"><h2 className="text-console-md text-primary">{intro.title}</h2><p>{intro.lead}</p><ol className="mt-1 list-decimal pl-5">{intro.steps.map((s, i) => <li key={i}>{s.text} <a className="underline" href={`${base}/${s.where}`}>Open</a></li>)}</ol></div>
        </section>
      )}

      {tab === "bring" && (
        <section aria-label="Bring a plan in" className="flex flex-col gap-4">
          <p className="text-console-sm text-muted">Start with a NEW event, never over a live one. Practise on a sample first, then paste the header row of your own sheet to see how its columns line up. The import screen shows a preview and asks you to confirm before anything is saved.</p>
          <div className="flex flex-wrap gap-2">
            <Button size="sm" variant="secondary" onClick={() => download("kramflow-sample-cue-sheet.csv", new Blob([sampleCsv()], { type: "text/csv" }))}>Download a sample (CSV)</Button>
            <Button size="sm" variant="secondary" onClick={() => void sampleXlsx()}>Download a sample (Excel)</Button>
            <a className="inline-flex min-h-9 items-center text-console-sm underline [@media(pointer:coarse)]:min-h-11" href={`${base}/operator/cue-sheet`}>Open this event&apos;s Plan</a>
            <a className="inline-flex min-h-9 items-center text-console-sm underline [@media(pointer:coarse)]:min-h-11" href="/dashboard">Your events (create or pick a practice event)</a>
          </div>
          <p className="text-console-meta text-muted-2">The sample is made up: no real person, contact or event.</p>
          <p className="text-console-sm text-muted" data-import-where>&ldquo;Open this event&apos;s Plan&rdquo; opens THIS event, not a practice copy, and does not open the import by itself. In the Plan, open the more-actions menu and choose &ldquo;Import cue sheet…&rdquo; (you need edit access). To practise safely, use &ldquo;Your events&rdquo; to create or pick a separate practice event, then open its Plan. Nothing is created for you.</p>
          <label className="flex flex-col gap-1 text-console-sm text-primary">Paste the first row of your own sheet (the column names)<Textarea rows={2} value={headers} onChange={(e) => setHeaders(e.target.value)} placeholder="Cue No, Start, Length, Title, Speaker" aria-describedby="mapping-note" /></label>
          <p id="mapping-note" className="text-console-meta text-muted-2">This only reads the names you paste, on this page. The suggestions are provisional: you confirm every mapping in the import preview. It does not read a file or import anything.</p>
          {headers.trim() && !row.ok && <p role="alert" className="text-console-sm text-status-orange" data-header-error>Couldn&apos;t read that row: {row.error} No columns were guessed. Check the quote marks, or paste the names again. This only reads the text you paste.</p>}
          {sugg.length > 0 && (
            <div data-mapping>
              <ul className="flex flex-col gap-1 text-console-sm">{sugg.map((s, i) => <li key={i} className="[overflow-wrap:anywhere]" data-confidence={s.confidence}><span className="text-primary">{s.header}</span> → {s.target ? <strong>{s.target}</strong> : <span className="text-muted">not mapped</span>} <span className="text-muted-2">({s.confidence === "exact" ? "same name" : s.confidence === "likely" ? "looks right, check a few rows" : "no match"}) {s.why}</span></li>)}</ul>
              {missingRequired(sugg).map((m, i) => <p key={i} role="alert" className="mt-1 text-console-sm text-status-orange">{m}.</p>)}
            </div>
          )}
          <p className="text-console-sm text-muted">Your data can leave at any time: the whole-event export is in the Plan screen&apos;s Export, with the schema documented. Imported content is recorded as imported; no earlier actual times or acknowledgements are invented.</p>
        </section>
      )}

      {tab === "rehearse" && (
        <section aria-label="Rehearse first" className="flex flex-col gap-3">
          <p className="text-console-sm text-muted">Before you rely on an unfamiliar workflow:</p>
          <ol className="list-decimal pl-5 text-console-sm text-primary">{REHEARSAL_STEPS.map((s, i) => <li key={i}>{s}</li>)}</ol>
          <a className="text-console-sm underline" href={`${base}/rehearsal`}>Open the Rehearsal view (not live)</a>
          <div className="rounded-control border border-line-soft p-3 text-console-sm text-muted" data-assist>
            <h2 className="text-console-md text-primary">Want a person to walk you through it?</h2>
            <p>KramFlow doesn&apos;t send this for you and no one has been contacted. If you want a walkthrough, you can copy this message and send it yourself.</p>
            <Textarea readOnly rows={4} value={ASSIST_COPY} aria-label="Message to copy" />
            <div className="mt-2"><Button size="sm" variant="secondary" onClick={() => void copy(ASSIST_COPY)}>Copy the message</Button></div>
          </div>
        </section>
      )}

      {tab === "limits" && (
        <section aria-label="What it does and doesn't do" className="flex flex-col gap-3" data-boundaries>
          <p className="text-console-sm text-muted">Plain statements. Where something has not been measured or proven, it says so.</p>
          <dl className="flex flex-col gap-3">{BOUNDARIES.map((b) => <div key={b.topic}><dt className="text-console-md text-primary">{b.topic}</dt><dd className="text-console-sm text-muted [overflow-wrap:anywhere]">{b.says}</dd></div>)}</dl>
        </section>
      )}
      {note && <p role="status" className="text-console-sm text-muted">{note}</p>}
    </div>
  );
}
