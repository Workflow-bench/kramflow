"use client";

import { useCallback, useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { AttemptsFor, useMutations } from "@/components/cue-sheet/mutation-context";
import { Modal } from "@/components/ui/modal";

interface TemplateRow { id: string; name: string; version: number; notes: string | null; cueCount: number; createdByName: string | null }
interface Starter { id: string; name: string; summary: string; cues: number }
interface List { enabled: boolean; templates: TemplateRow[]; starters: Starter[]; notCarried: string[] }
interface Preview { apply: { cueId: string; name: string; field: string; to: unknown }[]; keepLocal: { cueId: string; name: string; field: string; template: unknown; local: unknown }[]; added: string[]; removed: { cueId: string; name: string }[] }
interface Review { name: string; baseVersion: number; latestVersion: number; upToDate: boolean; preview: Preview }
type Tab = "start" | "save" | "update";
const FIELD = (f: string) => ({ durationMinutes: "length", mic: "mic", track: "track", sidescreen: "side screens", hallLights: "hall lights", stageLights: "stage lights", stageNotes: "stage notes", presenterRequirement: "what the presenter needs", cameraAngle: "camera angle", pptSide: "slides" })[f] ?? f;
const show = (v: unknown) => (v === null || v === undefined || v === "" ? "none" : String(v));

// Templates (KF-151..154). Starting points and saved templates make NEW shows (new ids, drafts, no presenters or times). A saved template is a numbered, unchangeable
// version of content. Updating a show from a newer version is previewed first, keeps what you changed, and applies only what you tick.
export function TemplatesDialog({ eventId, open, onClose, sessionId, sessionLabel, onChanged }: { eventId: string; open: boolean; onClose: () => void; sessionId: string; sessionLabel: string; onChanged: (newShowId?: string) => void }) {
  const [tab, setTab] = useState<Tab>("start");
  const [list, setList] = useState<List | "error" | null>(null);
  const [day, setDay] = useState("");
  const [label, setLabel] = useState("");
  const [name, setName] = useState("");
  const [review, setReview] = useState<Review | null | "none" | "off" | "error">(null);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const { run } = useMutations();
  const base = `/api/events/${encodeURIComponent(eventId)}/templates`;
  const read = useCallback(() => { fetch(base, { cache: "no-store" }).then((r) => r.json()).then((d) => setList(d.ok ? d : "error")).catch(() => setList("error")); }, [base]);
  useEffect(() => { if (open) read(); }, [open, read]);
  useEffect(() => {
    if (!open || tab !== "update" || !sessionId) return;
    let alive = true;
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setReview(null);
    fetch(`${base}?review=${encodeURIComponent(sessionId)}`, { cache: "no-store" }).then((r) => r.json()).then((d) => { if (!alive) return; setReview(!d.ok ? "error" : d.enabled === false ? "off" : d.review ?? "none"); setPicked(new Set((d.review?.preview?.apply ?? []).map((x: { cueId: string; field: string }) => `${x.cueId}|${x.field}`))); }).catch(() => alive && setReview("error"));
    return () => { alive = false; };
  }, [open, tab, sessionId, base]);
  if (!open) return null;

  // Every template write goes through the shared bounded lifecycle (R1 F5): an unreadable or lost answer is unknown, nothing is sent again automatically, and a second press
  // for the same intent waits. A template write is not safe to repeat blindly, so there is no replay.
  async function send(body: Record<string, unknown>, ok: (d: Record<string, any>) => string) { // eslint-disable-line @typescript-eslint/no-explicit-any
    setBusy(true); setNote(null);
    let answer: Record<string, any> | null = null; // eslint-disable-line @typescript-eslint/no-explicit-any
    const res = await run({ key: `templates:${tab}:${sessionId}`, label: tab === "start" ? "Start a show from a template" : tab === "save" ? "Save this show as a template" : "Update this show from a template", url: base, method: "POST", body, okMessage: "Done.", confirms: (j) => { answer = j as Record<string, any>; return !!j && (j as { ok?: unknown }).ok === true; }, stopWarning: "Look at the show list and the template list before trying again: it may already have been done." }); // eslint-disable-line @typescript-eslint/no-explicit-any
    setBusy(false);
    if (res.kind === "ok" && answer) { const d = answer as Record<string, any>; setNote({ ok: true, text: ok(d) }); read(); onChanged(d.sessionId); return d; } // eslint-disable-line @typescript-eslint/no-explicit-any
    setNote({ ok: false, text: res.kind === "unknown" ? `${res.message} It is listed on the page as waiting; check the show list before trying again.` : res.message });
    return null;
  }
  const L = list && list !== "error" ? list : null;
  return (
    <Modal open onClose={onClose} title="Templates" size="lg">
      <div className="flex flex-col gap-3" data-templates>
        <div role="tablist" aria-label="Templates" className="flex gap-1">
          {([["start", "Start a show"], ["save", "Save this show"], ["update", "Update this show"]] as const).map(([id, t]) => <button key={id} role="tab" aria-selected={tab === id} onClick={() => { setTab(id); setNote(null); }} className={`px-3 py-2 text-console-sm border-b-2 cursor-pointer min-h-[2.75rem] ${tab === id ? "border-accent text-primary" : "border-transparent text-muted hover:text-primary"}`}>{t}</button>)}
        </div>
        <AttemptsFor prefix="templates:" />
        {list === "error" && <p role="alert" className="text-console-sm text-status-red">Couldn&apos;t read templates.</p>}
        {L && !L.enabled && <p className="text-console-sm text-muted">Saved templates aren&apos;t enabled on this database yet. The starting points still work.</p>}
        {tab === "start" && L && (
          <div className="flex flex-col gap-3">
            <div className="grid gap-2 sm:grid-cols-2"><label className="flex flex-col gap-1 text-console-sm text-primary">Day<Input value={day} onChange={(e) => setDay(e.target.value)} placeholder="Day 2" maxLength={80} /></label><label className="flex flex-col gap-1 text-console-sm text-primary">New show name<Input value={label} onChange={(e) => setLabel(e.target.value)} placeholder="Morning" maxLength={80} /></label></div>
            <div className="flex flex-wrap items-center gap-2 rounded-control border border-line-soft px-3 py-2"><span className="flex-1 min-w-0 text-console-sm text-primary">Duplicate “{sessionLabel}”<span className="block text-console-meta text-muted-2">Content only, as a fresh show of drafts. No times, presenters, crew, readiness or history.</span></span><Button size="sm" variant="secondary" disabled={busy || !sessionId || !day.trim() || !label.trim()} onClick={() => void send({ action: "make", fromSession: sessionId, dayLabel: day, sessionLabel: label }, (d) => `Made ${d.cues} draft cues.`)}>Duplicate show</Button></div>
            <h3 className="text-console-label uppercase tracking-wide text-muted-2">Starting points (proposed defaults: change every length)</h3>
            <ul className="flex flex-col gap-1">{L.starters.map((s) => <li key={s.id} className="flex flex-wrap items-center gap-2 rounded-control border border-line-soft px-3 py-2"><span className="flex-1 min-w-0"><span className="block text-console-sm text-primary">{s.name}</span><span className="block text-console-meta text-muted-2">{s.summary} ({s.cues} cues)</span></span><Button size="sm" variant="secondary" disabled={busy || !day.trim() || !label.trim()} onClick={() => void send({ action: "make", starter: s.id, dayLabel: day, sessionLabel: label }, (d) => `Made ${d.cues} draft cues.`)}>Make show</Button></li>)}</ul>
            {L.templates.length > 0 && <><h3 className="text-console-label uppercase tracking-wide text-muted-2">Your templates</h3>
            <ul className="flex flex-col gap-1">{L.templates.map((t) => <li key={t.id} className="flex flex-wrap items-center gap-2 rounded-control border border-line-soft px-3 py-2"><span className="flex-1 min-w-0"><span className="block text-console-sm text-primary">{t.name} · version {t.version}</span><span className="block text-console-meta text-muted-2">{t.cueCount} cues{t.createdByName ? ` · saved by ${t.createdByName}` : ""}</span></span><Button size="sm" variant="secondary" disabled={busy || !day.trim() || !label.trim()} onClick={() => void send({ action: "make", template: t.name, version: t.version, dayLabel: day, sessionLabel: label }, (d) => `Made ${d.cues} draft cues from version ${t.version}.`)}>Make show</Button></li>)}</ul></>}
            <p className="text-console-meta text-muted-2">Not carried over: {L.notCarried.join("; ")}.</p>
          </div>
        )}
        {tab === "save" && L && (
          <div className="flex flex-col gap-2">
            <p className="text-console-sm text-muted">Saves “{sessionLabel}” as the next version of a template. Cut cues are left out. Saving under an existing name adds a new version; old versions never change.</p>
            <label className="flex max-w-sm flex-col gap-1 text-console-sm text-primary">Template name<Input value={name} onChange={(e) => setName(e.target.value)} maxLength={80} list="template-names" /></label>
            <datalist id="template-names">{L.templates.map((t) => <option key={t.id} value={t.name} />)}</datalist>
            <div><Button size="sm" variant="primary" disabled={busy || !name.trim() || !sessionId} onClick={() => void send({ action: "save", sessionId, name }, (d) => `Saved “${d.name}” version ${d.version} (${d.cues} cues).`)}>Save as template</Button></div>
            <p className="text-console-meta text-muted-2">Not carried over: {L.notCarried.join("; ")}.</p>
          </div>
        )}
        {tab === "update" && (
          <div className="flex flex-col gap-2">
            {review === null && <p className="text-console-sm text-muted" role="status">Comparing…</p>}
            {review === "error" && <p role="alert" className="text-console-sm text-status-red">Couldn&apos;t compare with the template. Nothing was changed.</p>}
            {review === "off" && <p className="text-console-sm text-muted">Saved templates aren&apos;t enabled on this database yet.</p>}
            {review === "none" && <p className="text-console-sm text-muted">This show wasn&apos;t made from a template, so there is nothing to update from.</p>}
            {review && typeof review === "object" && (
              <>
                <p className="text-console-sm text-primary">Made from “{review.name}” version {review.baseVersion}; the newest is version {review.latestVersion}.{review.upToDate ? " Nothing newer." : ""} Nothing changes until you apply.</p>
                {review.preview.apply.length > 0 && <fieldset className="rounded-control border border-line-soft p-2"><legend className="px-1 text-console-label uppercase text-muted-2">Would change (you have not edited these)</legend>{review.preview.apply.map((x) => { const k = `${x.cueId}|${x.field}`; return <label key={k} className="flex items-start gap-2 py-1 text-console-sm text-primary"><input type="checkbox" checked={picked.has(k)} onChange={(e) => setPicked((p) => { const n = new Set(p); if (e.target.checked) n.add(k); else n.delete(k); return n; })} /><span>{x.name}: {FIELD(x.field)} → {show(x.to)}</span></label>; })}</fieldset>}
                {review.preview.keepLocal.length > 0 && <div className="text-console-sm text-muted"><p className="text-console-label uppercase text-muted-2">Kept as you have it (you changed these)</p><ul>{review.preview.keepLocal.map((x) => <li key={`${x.cueId}|${x.field}`}>{x.name}: {FIELD(x.field)} is {show(x.local)}; the template now says {show(x.template)}.</li>)}</ul></div>}
                {review.preview.added.length > 0 && <p className="text-console-sm text-muted">New in the template, not added here: {review.preview.added.join(", ")}.</p>}
                {review.preview.removed.length > 0 && <p className="text-console-sm text-muted">No longer in the template, not removed here: {review.preview.removed.map((r) => r.name).join(", ")}.</p>}
                <div><Button size="sm" variant="primary" disabled={busy || picked.size === 0} onClick={() => void send({ action: "apply", sessionId, picks: [...picked].map((k) => ({ cueId: k.split("|")[0], field: k.split("|")[1] })) }, (d) => `Applied ${d.applied} change${d.applied === 1 ? "" : "s"}.${d.skipped?.length ? ` ${d.skipped.length} skipped.` : ""}`)}>Apply {picked.size} chosen change{picked.size === 1 ? "" : "s"}</Button></div>
              </>
            )}
          </div>
        )}
        {note && <p role={note.ok ? "status" : "alert"} className={`text-console-sm ${note.ok ? "text-status-green" : "text-status-red"}`}>{note.text}</p>}
        <div className="flex justify-end"><Button variant="primary" size="sm" onClick={onClose}>Done</Button></div>
      </div>
    </Modal>
  );
}
