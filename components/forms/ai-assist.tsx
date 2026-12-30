"use client";

import { useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { MutationNotices, MutationScope, useCreateMutations, useMutations } from "@/components/cue-sheet/mutation-context";
import { parseHeaderRow } from "@/lib/onboarding/mapping-help";
import { boundedRead } from "@/lib/bounded-read";
import { BASELINE_HEADER, DATE_INVALID, encodeBaseline, parseDetailsRow } from "@/lib/domain/event-details";

interface Fact { field: string; value: string; quote: string; confidence: "low" | "medium" | "high"; uncertain?: boolean; start: number; end: number }
interface BriefAnswer { facts: Fact[]; rejected: { field: string; value: string; reason: string }[]; missing: string[]; sourceLength: number }
interface Proposal { column: string; target: string; confidence: number; needsReview: boolean; note: string | null }
interface MapAnswer { proposals: Proposal[]; dropped: { column: string; reason: string }[]; unmapped: string[]; diff: { column: string; target: string; sample: string[] }[] }
const EVENT_FIELDS: Record<string, string> = { eventName: "name", date: "event_date", venue: "venue" };

async function bounded<T>(url: string, init: RequestInit): Promise<{ ok: true; data: T } | { ok: false; text: string }> {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), 120_000);
  try {
    const r = await fetch(url, { ...init, signal: ctl.signal });
    const d = await r.json().catch(() => null);
    if (!r.ok || !d?.ok) return { ok: false, text: d?.error ?? "That didn't work." };
    return { ok: true, data: d as T };
  } catch (e) { return { ok: false, text: e instanceof Error && e.name === "AbortError" ? "No answer in time. Nothing was changed." : "Couldn't reach the server. Nothing was changed." }; } finally { clearTimeout(t); }
}

/** Optional AI help that only PROPOSES (KF-330, KF-331). Nothing is applied until a person confirms it field by field; where the AI is off, the panel says so. */
export function AiAssist({ eventId }: { eventId: string }) {
  const m = useCreateMutations(() => {});
  return <MutationScope value={m}><div className="mt-4 flex flex-col gap-3" data-ai-assist><BriefFacts eventId={eventId} /><MappingHelp eventId={eventId} /></div></MutationScope>;
}

function BriefFacts({ eventId }: { eventId: string }) {
  const { run } = useMutations();
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [ans, setAns] = useState<BriefAnswer | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [edits, setEdits] = useState<Record<number, string>>({});
  const [picked, setPicked] = useState<Set<number>>(new Set());
  const [note, setNote] = useState<string | null>(null);
  const seq = useRef(0);
  async function find() {
    const mine = ++seq.current;
    setBusy(true); setErr(null); setAns(null); setEdits({}); setPicked(new Set()); setNote(null);
    const f = new FormData(); f.set("eventId", eventId); f.set("text", text);
    const r = await bounded<BriefAnswer>("/api/ai/brief-extract", { method: "POST", body: f });
    if (mine !== seq.current) return;
    setBusy(false);
    if (r.ok) setAns(r.data); else setErr(r.text);
  }
  const value = (i: number) => edits[i] ?? ans!.facts[i].value;
  const applicable = ans ? ans.facts.map((f, i) => ({ f, i })).filter(({ f, i }) => picked.has(i) && EVENT_FIELDS[f.field] && value(i).trim()) : [];
  async function apply() {
    // Only the event name, date and venue can be written from here, only the ones a person ticked, with the value as the person left it, through the bounded lifecycle.
    const body: Record<string, string> = {};
    for (const { f, i } of applicable) body[EVENT_FIELDS[f.field]] = value(i).trim();
    // The write is a conditional one on the details as they are right now (the server compares them atomically), so a change made elsewhere while the brief was being reviewed is
    // reported, not overwritten. If the current details cannot be read, nothing is sent.
    let baseline: ReturnType<typeof parseDetailsRow> = null;
    try {
      const cur = await boundedRead(`/api/events/${encodeURIComponent(eventId)}`, 8000);
      const o = cur.json as { ok?: unknown; event?: unknown } | null;
      baseline = cur.ok && o?.ok === true ? parseDetailsRow(o.event, eventId) : null;
    } catch { baseline = null; }
    if (!baseline) { setNote("Couldn't read the current event details, so nothing was saved. Try again."); return; }
    const res = await run({
      key: "brief-apply", label: "Save the confirmed event details", url: `/api/events/${encodeURIComponent(eventId)}`, method: "PATCH", body,
      headers: { [BASELINE_HEADER]: encodeBaseline(baseline) },
      okMessage: "Saved.",
      confirms: (j) => {
        const o = j as { ok?: unknown; event?: unknown } | null;
        const ev = o && o.ok === true ? parseDetailsRow(o.event, eventId) : null;
        if (!ev) return false;
        return (body.name === undefined || ev.name === body.name) && (body.event_date === undefined || ev.event_date === body.event_date) && (body.venue === undefined || ev.venue === body.venue);
      },
      stopWarning: "Look at Event Details before saving again.",
    });
    if (res.kind === "refused" && res.code === "details_conflict") { setNote("The event details changed somewhere else while you were reviewing. Nothing was saved. Read Event Details, then run this again if it still applies."); return; }
    if (res.kind === "refused" && res.errors) { setNote(`${res.errors.event_date ? `${DATE_INVALID} ` : ""}${Object.entries(res.errors).filter(([k]) => k !== "event_date").map(([, v]) => v).join(" ")} Nothing was saved.`.trim()); return; }
    setNote(res.message);
  }
  return (
    <details className="rounded-panel border border-line-soft px-fit-3 py-2" data-brief-facts>
      <summary className="cursor-pointer text-console-sm text-primary">Read a brief into facts to check (optional)</summary>
      <div className="mt-2 flex flex-col gap-2">
        <p className="text-console-meta text-muted-2">Paste an event brief. The AI lists only what the text says, with the exact words it came from. Nothing is saved until you tick a fact, check its value and confirm.</p>
        <Textarea rows={5} value={text} onChange={(e) => setText(e.target.value)} aria-label="Event brief" placeholder="Paste the brief here" />
        <div><Button size="sm" variant="secondary" disabled={!text.trim() || busy} loading={busy} aria-describedby="why-brief" onClick={() => void find()}>Find facts</Button></div>
        <p id="why-brief" className="text-console-meta text-muted-2">{!text.trim() ? "Find facts is unavailable: paste the brief first." : ""}</p>
        {err && <p role="alert" className="text-console-sm text-status-red">{err}</p>}
        {ans && (
          <div className="flex flex-col gap-2">
            {ans.facts.length === 0 ? <p className="text-console-sm text-muted">No stated facts were found.</p> : (
              <ul className="flex flex-col gap-2">{ans.facts.map((f, i) => (
                <li key={i} className="rounded-control border border-line-soft p-2 text-console-sm" data-fact={f.field} data-uncertain={String(!!f.uncertain)}>
                  <label className="flex items-start gap-2"><input type="checkbox" checked={picked.has(i)} disabled={!EVENT_FIELDS[f.field]} onChange={(e) => setPicked((p) => { const n = new Set(p); if (e.target.checked) n.add(i); else n.delete(i); return n; })} aria-label={`Use ${f.field}`} />
                    <span className="min-w-0 flex-1"><strong className="text-primary">{f.field}</strong> <span className="text-muted-2">({f.confidence} confidence{f.uncertain ? ", UNCERTAIN: the document is unclear or disagrees with itself" : ""})</span>
                      <input className="mt-1 w-full min-w-0 rounded-control border border-line bg-background px-2 py-1 text-primary" value={value(i)} onChange={(e) => setEdits((x) => ({ ...x, [i]: e.target.value }))} aria-label={`Value for ${f.field}`} />
                      <span className="mt-1 block text-console-meta text-muted-2 [overflow-wrap:anywhere]">From the text (characters {f.start}–{f.end}): “{f.quote}”</span>
                      {!EVENT_FIELDS[f.field] && <span className="block text-console-meta text-muted-2">Kept for review only: this isn&apos;t an event detail, so it is not written from here.</span>}
                    </span></label>
                </li>))}</ul>
            )}
            {ans.missing.length > 0 && <p className="text-console-sm text-status-orange" data-missing>The brief does not say: {ans.missing.join(", ")}. Nothing was filled in for these.</p>}
            {ans.rejected.length > 0 && <p className="text-console-meta text-muted-2">{ans.rejected.length} suggested fact{ans.rejected.length === 1 ? " was" : "s were"} thrown away because the words were not in the brief or did not support the value.</p>}
            <div><Button size="sm" variant="primary" disabled={applicable.length === 0} aria-describedby="why-apply-brief" onClick={() => void apply()}>Save the ticked event details</Button></div>
            <p id="why-apply-brief" className="text-console-meta text-muted-2">{applicable.length === 0 ? "Save is unavailable: tick an event name, date or venue first. Only you can decide what is saved." : ""}</p>
            <MutationNotices />
            {note && <p role="status" className="text-console-sm text-muted">{note}</p>}
          </div>
        )}
      </div>
    </details>
  );
}

function MappingHelp({ eventId }: { eventId: string }) {
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [ans, setAns] = useState<MapAnswer | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [ok, setOk] = useState<Set<string>>(new Set());
  const headers = parseHeaderRow(text);
  async function ask() {
    setBusy(true); setErr(null); setAns(null); setOk(new Set());
    const lines = text.split(/\r?\n/).filter(Boolean);
    const rows = lines.slice(1, 4).map((l) => Object.fromEntries(headers.map((h, i) => [h, (l.split(/\t|;|,/)[i] ?? "").trim()])));
    const r = await bounded<MapAnswer>("/api/ai/sheet-mapping", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ eventId, headers, rows }) });
    setBusy(false);
    if (r.ok) setAns(r.data); else setErr(r.text);
  }
  return (
    <details className="rounded-panel border border-line-soft px-fit-3 py-2" data-mapping-help>
      <summary className="cursor-pointer text-console-sm text-primary">Suggest how my spreadsheet&apos;s columns map (optional)</summary>
      <div className="mt-2 flex flex-col gap-2">
        <p className="text-console-meta text-muted-2">Paste the header row and a few rows of your sheet. The AI proposes where each column goes. Phone numbers and emails are removed before anything is sent. Nothing is imported: you confirm each column, then use the import&apos;s own column step.</p>
        <Textarea rows={4} value={text} onChange={(e) => setText(e.target.value)} aria-label="Header row and a few rows" />
        <div><Button size="sm" variant="secondary" disabled={headers.length === 0 || busy} loading={busy} aria-describedby="why-map" onClick={() => void ask()}>Suggest a mapping</Button></div>
        <p id="why-map" className="text-console-meta text-muted-2">{headers.length === 0 ? "Suggest a mapping is unavailable: paste the header row first." : ""}</p>
        {err && <p role="alert" className="text-console-sm text-status-red">{err}</p>}
        {ans && (
          <div className="flex flex-col gap-2" data-mapping-answer>
            <ul className="flex flex-col gap-1">{ans.proposals.map((p) => (
              <li key={p.column} className="text-console-sm [overflow-wrap:anywhere]" data-needs-review={String(p.needsReview)}>
                <label className="flex items-start gap-2"><input type="checkbox" checked={ok.has(p.column)} onChange={(e) => setOk((s) => { const n = new Set(s); if (e.target.checked) n.add(p.column); else n.delete(p.column); return n; })} aria-label={`Accept ${p.column}`} />
                  <span><strong className="text-primary">{p.column}</strong> → {p.target} <span className="text-muted-2">({Math.round(p.confidence * 100)}% sure{p.needsReview ? ", NEEDS REVIEW" : ""}){p.note ? ` ${p.note}` : ""}</span>
                    {ans.diff.find((d) => d.column === p.column) && <span className="block text-console-meta text-muted-2">First rows would become: {ans.diff.find((d) => d.column === p.column)!.sample.join(" | ")}</span>}</span></label>
              </li>))}</ul>
            {ans.unmapped.length > 0 && <p className="text-console-meta text-muted-2">Not mapped: {ans.unmapped.join(", ")}.</p>}
            {ans.dropped.length > 0 && <p className="text-console-meta text-muted-2">{ans.dropped.length} suggestion{ans.dropped.length === 1 ? "" : "s"} dropped (not a real column or mapped twice).</p>}
            <p className="text-console-sm text-muted" data-accepted-summary>{ok.size === 0 ? "You haven't accepted any column yet. Nothing is applied." : `You accepted ${ok.size} column${ok.size === 1 ? "" : "s"}: ${ans.proposals.filter((p) => ok.has(p.column)).map((p) => `${p.column} → ${p.target}`).join("; ")}. Use these in the import's column step; this panel does not import anything.`}</p>
          </div>
        )}
      </div>
    </details>
  );
}
