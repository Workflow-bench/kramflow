"use client";

import { useEffect, useMemo, useState } from "react";
import { Badge } from "@/components/ui/badge";
import { LinkButton, Button } from "@/components/ui/button";
import { FormField } from "@/components/ui/form-field";
import { Modal } from "@/components/ui/modal";
import { NativeSelect } from "@/components/readiness/parts";
import { Input } from "@/components/ui/input";

// Export, with a look at exactly what will leave BEFORE it does (inventory KF-086/087/085): the format, the columns, which private fields are
// included, which are held back for this person's role and why, whether the file is a draft or an issued version, the time zone, and (for a
// pack made from an issued version) which version. The preview comes from the same server builder as the download.
interface Preview {
  format: string;
  pack: string;
  provenanceRows: [string, string][];
  columns: { key: string; header: string }[];
  omitted: { key: string; header: string; reason: string }[];
  privateIncluded: string[];
  xlsxNote: string | null;
  sessions: { id: string; label: string; cues: number }[];
  sample: Record<string, unknown>[];
}
interface Issue { id: string; versionNumber: number; label: string | null; issuedAt: string }

export function ExportDialog({ open, onClose, eventId, sessions, activeSessionId }: { open: boolean; onClose: () => void; eventId: string; sessions: { id: string; label: string }[]; activeSessionId: string | null }) {
  const [format, setFormat] = useState<"xlsx" | "json" | "csv">("xlsx");
  const [pack, setPack] = useState<"full" | "av" | "presenters" | "caller" | "crew" | "venue">("full");
  const [scope, setScope] = useState<string>("all");
  const [source, setSource] = useState<string>("current");
  const [issues, setIssues] = useState<Issue[]>([]);
  const [result, setResult] = useState<{ key: string; preview: Preview | null; error: string | null } | null>(null);

  useEffect(() => {
    if (!open) return;
    let live = true;
    fetch(`/api/events/${encodeURIComponent(eventId)}/issues`, { cache: "no-store" })
      .then((r) => r.json())
      .then((d) => live && Array.isArray(d?.issues) && setIssues(d.issues))
      .catch(() => {});
    return () => { live = false; };
  }, [open, eventId]);

  const qs = useMemo(() => {
    const p = new URLSearchParams({ eventId, format });
    if (format !== "xlsx") p.set("pack", pack);
    if (scope !== "all" && format !== "xlsx") p.set("sessionId", scope);
    if (source !== "current" && format !== "xlsx") p.set("issue", source);
    return p.toString();
  }, [eventId, format, pack, scope, source]);

  useEffect(() => {
    if (!open) return;
    const ctl = new AbortController();
    fetch(`/api/cue-sheet/export?${qs}&preview=1`, { cache: "no-store", signal: ctl.signal })
      .then(async (r) => ({ ok: r.ok, body: await r.json().catch(() => null) }))
      .then(({ ok, body }) => setResult({ key: qs, preview: ok && body?.preview ? body.preview : null, error: ok ? null : body?.error ?? "Couldn't prepare the preview." }))
      .catch((e) => e?.name !== "AbortError" && setResult({ key: qs, preview: null, error: "Couldn't reach the server, so nothing can be previewed or downloaded." }));
    return () => ctl.abort();
  }, [open, qs]);

  // A result for an older choice is never shown as if it were for this one.
  const current = result && result.key === qs ? result : null;
  const pv = current?.preview ?? null;
  const row = (k: string) => pv?.provenanceRows.find((r) => r[0] === k)?.[1];
  const isDraft = !!pv && /DRAFT|unknown/i.test(row("Plan") ?? "");

  return (
    <Modal open={open} onClose={onClose} title="Export" size="lg">
      <div className="flex flex-col gap-4">
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <FormField label="Format">
            <NativeSelect value={format} onChange={(v) => setFormat(v as typeof format)} aria-label="Format">
              <option value="xlsx">Excel (the import template layout)</option>
              <option value="csv">CSV</option>
              <option value="json">JSON (whole event, with provenance)</option>
            </NativeSelect>
          </FormField>
          <FormField label="Which fields">
            <NativeSelect value={format === "xlsx" ? "full" : pack} onChange={(v) => setPack(v as typeof pack)} aria-label="Which fields" disabled={format === "xlsx"}>
              <option value="full">Everything</option>
              <option value="av">Audio, video and lights</option>
              <option value="presenters">Presenters</option>
              <option value="caller">Caller</option>
              <option value="crew">Crew</option>
              <option value="venue">Venue</option>
            </NativeSelect>
          </FormField>
          <FormField label="Which part of the event">
            <NativeSelect value={format === "xlsx" ? "all" : scope} onChange={setScope} aria-label="Which part of the event" disabled={format === "xlsx"}>
              <option value="all">The whole event</option>
              {sessions.map((s) => (<option key={s.id} value={s.id}>{s.label}{s.id === activeSessionId ? " (this one)" : ""}</option>))}
            </NativeSelect>
          </FormField>
          <FormField label="Made from">
            <NativeSelect value={format === "xlsx" ? "current" : source} onChange={setSource} aria-label="Made from" disabled={format === "xlsx"}>
              <option value="current">The plan as it is now</option>
              {issues.map((i) => (<option key={i.id} value={i.id}>Issued version {i.versionNumber}{i.label ? `: ${i.label}` : ""}</option>))}
            </NativeSelect>
          </FormField>
        </div>

        <section aria-label="What this file will contain" className="rounded-panel border border-line-soft px-4 py-3 flex flex-col gap-2" data-export-preview>
          {!current && <p role="status" className="text-console-meta text-muted-2">Preparing the preview…</p>}
          {current?.error && <p role="alert" className="text-console-meta text-status-red">{current.error}</p>}
          {pv && (
            <>
              <div className="flex items-center gap-2 flex-wrap">
                <Badge tone={isDraft ? "orange" : "green"} dot>{isDraft ? "Draft or unknown" : "Issued"}</Badge>
                <span className="text-console-sm text-primary" data-plan-label>{row("Plan")}</span>
              </div>
              <p className="text-console-meta text-muted-2">Time zone: <strong className="text-muted">{row("Event time zone")}</strong> · {pv.sessions.map((s) => `${s.label} (${s.cues} cue${s.cues === 1 ? "" : "s"})`).join(", ")}</p>
              {row("Contacts") && <p className="text-console-meta text-status-orange">{row("Contacts")}</p>}
              <div>
                <h3 className="text-console-label uppercase tracking-wide text-muted-2 mb-1">Columns ({pv.columns.length})</h3>
                <ul className="flex flex-wrap gap-1.5" data-export-columns>
                  {pv.columns.map((c) => (
                    <li key={c.key}><Badge tone={pv.privateIncluded.includes(c.header) ? "orange" : "muted"}>{c.header}{pv.privateIncluded.includes(c.header) ? " (private)" : ""}</Badge></li>
                  ))}
                </ul>
              </div>
              {pv.privateIncluded.length > 0 && <p role="note" data-private-included className="text-console-meta text-status-orange">This file includes private information: {pv.privateIncluded.join(", ")}. Share it only with people who should have it.</p>}
              {pv.omitted.length > 0 && (
                <p data-export-omitted className="text-console-meta text-muted-2">Held back for your access: {pv.omitted.map((o) => `${o.header} (${o.reason})`).join("; ")}</p>
              )}
              {pv.xlsxNote && <p className="text-console-meta text-muted-2">{pv.xlsxNote}</p>}
              <p className="text-console-meta text-muted-2">Generated when you download. If the plan changes after that, the file is out of date.</p>
            </>
          )}
        </section>

        <section aria-label="Whole event data" className="rounded-panel border border-line-soft px-4 py-3 text-console-sm text-muted" data-full-export>
          <p><strong className="text-primary">Whole event as data (JSON).</strong> The plan, issued versions, actuals, requirements and media references in one documented file (schema kramflow-event-export/1). It never contains presenter phone numbers or emails, and it holds links to media, not the files.</p>
          <LinkButton href={`/api/events/${encodeURIComponent(eventId)}/export/full`} variant="secondary" size="sm" className="mt-2">Download whole event data</LinkButton>
        </section>
        <FreshnessCheck eventId={eventId} pack={format === "xlsx" ? "full" : pack} sessionId={scope !== "all" && format !== "xlsx" ? scope : null} />

        <div className="flex justify-end gap-2">
          <Button variant="ghost" onClick={onClose}>Close</Button>
          {pv ? (
            <LinkButton href={`/api/cue-sheet/export?${qs}`} variant="primary" onClick={() => setTimeout(onClose, 300)}>Download</LinkButton>
          ) : (
            <Button variant="primary" disabled>Download</Button>
          )}
        </div>
      </div>
    </Modal>
  );
}

// Is a file I already have still current? Type what the file's info sheet or first lines say. Read only; it changes nothing.
function FreshnessCheck({ eventId, pack, sessionId }: { eventId: string; pack: string; sessionId: string | null }) {
  const [issue, setIssue] = useState("");
  const [fp, setFp] = useState("");
  const [out, setOut] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  return (
    <section aria-label="Check a file you already have" className="rounded-panel border border-line-soft px-4 py-3" data-freshness>
      <h3 className="text-console-label uppercase tracking-wide text-muted-2">Is a file I already have still current?</h3>
      <form className="mt-2 flex flex-wrap items-end gap-2" onSubmit={async (e) => {
        e.preventDefault(); setBusy(true); setOut(null);
        try {
          const qs = new URLSearchParams({ issue: issue.trim().toLowerCase() === "draft" ? "draft" : issue.trim(), pack, ...(fp.trim() ? { fingerprint: fp.trim() } : {}), ...(sessionId ? { sessionId } : {}) });
          const r = await fetch(`/api/events/${encodeURIComponent(eventId)}/export/freshness?${qs}`, { cache: "no-store" });
          const d = await r.json().catch(() => ({}));
          setOut(r.ok && d.ok ? { ok: d.answer === "current", text: d.text } : { ok: false, text: d.error ?? "Couldn't check." });
        } catch { setOut({ ok: false, text: "Couldn't reach the server, so nothing was checked." }); } finally { setBusy(false); }
      }}>
        <label className="flex flex-col gap-1 text-console-sm text-primary">Issued version (a number, or draft)<Input value={issue} onChange={(e) => setIssue(e.target.value)} className="w-40" /></label>
        <label className="flex flex-col gap-1 text-console-sm text-primary">Fingerprint (optional)<Input value={fp} onChange={(e) => setFp(e.target.value)} className="w-56" /></label>
        <Button type="submit" size="sm" variant="secondary" disabled={busy || !issue.trim()}>Check</Button>
      </form>
      {out && <p role="status" className={`mt-2 text-console-sm ${out.ok ? "text-status-green" : "text-status-orange"}`}>{out.text}</p>}
    </section>
  );
}
