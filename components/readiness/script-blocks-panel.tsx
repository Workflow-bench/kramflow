"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { ArrowDown, ArrowUp, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { WhyDisabled } from "@/components/ui/why-disabled";
import { Textarea } from "@/components/ui/textarea";
import { RichText } from "@/components/ui/rich-text";
import { MutationNotices, useAttempts, useMutations } from "@/components/cue-sheet/mutation-context";
import { boundedJson } from "@/lib/use-readiness";
import { FormModal, type FormDraft } from "@/components/readiness/use-form-draft";
import { BLOCK_LABEL, orderBlocks, readEstimate, type BlockKind, type ScriptBlock } from "@/lib/domain/script-blocks";

type Rec = { id: string; version: number; data: { cueId: string; blockKind: BlockKind; text: string; position?: number } };
export type BlocksLoad =
  | { s: "loading" }
  | { s: "off" }
  | { s: "error" }
  /** `refreshError`: the last re-read failed (slow, offline, a server error), so these are the blocks from the last good read and may be out of date. */
  | { s: "ready"; blocks: (ScriptBlock & { version: number })[]; manager: boolean; refreshError?: boolean };

/**
 * All script blocks for the event, with the viewer's standing. Operator-private blocks are already withheld by the server for people who may not read them.
 * Reads are bounded (one deadline over headers AND body) and sequenced: an older answer that arrives after a newer request, after the event or account
 * changed, or after the screen is gone is ignored. A failed re-read keeps the last good blocks and says so; losing access (401/403, and 404, which the records route uses for a missing or revoked event membership) removes them, and the
 * manager standing with them, so a cached "manager" can never outlive the account that had it.
 */
export function useScriptBlocks(eventId: string, userId: string | null) {
  const ident = `${eventId}|${userId ?? ""}`;
  const [load, setLoad] = useState<BlocksLoad>({ s: "loading" });
  const [forIdent, setForIdent] = useState(ident);
  const seq = useRef(0);
  if (forIdent !== ident) { // another event or account: nothing from the previous one is shown, and its in-flight read is ignored
    setForIdent(ident);
    setLoad({ s: "loading" });
  }
  const read = useCallback(() => {
    const mine = ++seq.current;
    const failed = () => { if (mine === seq.current) setLoad((cur) => (cur.s === "ready" ? { ...cur, refreshError: true } : { s: "error" })); };
    return boundedJson(`/api/events/${encodeURIComponent(eventId)}/records?kind=script_block`)
      .then((r) => {
        if (mine !== seq.current) return;
        const d = r.json as { ok?: boolean; enabled?: boolean; viewer?: { manager?: boolean }; records?: Rec[] } | null;
        if (r.status === 401 || r.status === 403 || r.status === 404) setLoad({ s: "error" });
        else if (!r.ok || !d || d.ok !== true) failed();
        else if (d.enabled === false) setLoad({ s: "off" });
        else if (!Array.isArray(d.records)) failed();
        else setLoad({ s: "ready", manager: !!d.viewer?.manager, blocks: d.records.map((x) => ({ id: x.id, version: x.version, cueId: x.data.cueId, blockKind: x.data.blockKind, text: x.data.text, position: x.data.position ?? 0 })) });
      })
      .catch(failed);
  }, [eventId]);
  useEffect(() => {
    const token = seq;
    void read();
    return () => { token.current++; };
  }, [read, ident]);
  return { load, read };
}

const KIND_CLASS: Record<BlockKind, string> = {
  spoken: "border-l-4 border-accent pl-3 text-console-md text-primary print:text-black",
  technical: "border-l-4 border-line pl-3 font-mono text-console-sm text-muted print:text-black",
  operator_private: "border-l-4 border-status-orange bg-status-orange/5 pl-3 text-console-sm text-muted print:hidden",
};

/** The typed blocks of one cue, in fixed reading order, with the read-time estimate labelled as an estimate (KF-402, 404). */
export function CueScriptBlocks({ blocks, manager, wpm, plannedMinutes }: { blocks: ScriptBlock[]; manager: boolean; wpm: number; plannedMinutes: number }) {
  const shown = orderBlocks(blocks).filter((b) => manager || b.blockKind !== "operator_private");
  if (shown.length === 0) return null;
  const est = readEstimate(shown, wpm, plannedMinutes);
  return (
    <div className="mt-1 flex flex-col gap-2" data-script-blocks>
      {shown.map((b) => (
        <div key={b.id} className={KIND_CLASS[b.blockKind]} data-block-kind={b.blockKind}>
          <span className="block text-console-label uppercase tracking-wide text-muted-2">{BLOCK_LABEL[b.blockKind]}</span>
          <RichText text={b.text} />
        </div>
      ))}
      {est.minutes !== null && <p className="text-console-meta text-muted-2 print:hidden" data-estimate>{est.text}</p>}
    </div>
  );
}

/** What is typed in the Script editor for one cue. Held by the page (not the dialog) so it can be protected on every exit and so closing the dialog does not end it. */
export interface ScriptDraft { cueId: string; cueTitle: string; kind: BlockKind; text: string }
export const newScriptDraft = (cueId: string, cueTitle: string): ScriptDraft => ({ cueId, cueTitle, kind: "spoken", text: "" });
/** Only typed text is unsaved work; picking a different kind alone is not. */
export const scriptDraftDirty = (d: ScriptDraft) => d.text.trim() !== "";

/** Late confirmation of a change (a late answer, a deliberate replay): what the page tells the open editor. */
export type LateConfirm = (a: { key: string; label: string } | null) => void;

/**
 * Add, reorder and remove the blocks of one cue. Bounded: 30 blocks, 2000 characters each. Every change is a versioned server write.
 * The attempts (frozen id and payload, no automatic resend, replay only on purpose) live in the PAGE's mutation scope, not here: closing this
 * dialog, discarding the typed text, or opening another cue's editor does not settle, forget or free any of them.
 */
export function ScriptEditorDialog({ form, eventId, blocks, onChanged, lateRef }: { form: FormDraft<ScriptDraft>; eventId: string; blocks: (ScriptBlock & { version: number })[]; onChanged: () => void; lateRef: React.MutableRefObject<LateConfirm> }) {
  const draft = form.draft;
  if (!draft) return null;
  return (
    <FormModal form={form} title={`Script: ${draft.cueTitle}`} size="lg">
      {(requestClose) => <ScriptEditorInner form={form} draft={draft} eventId={eventId} blocks={blocks} onChanged={onChanged} lateRef={lateRef} requestClose={requestClose} />}
    </FormModal>
  );
}
function ScriptEditorInner({ form, draft, eventId, blocks, onChanged, lateRef, requestClose }: { form: FormDraft<ScriptDraft>; draft: ScriptDraft; eventId: string; blocks: (ScriptBlock & { version: number })[]; onChanged: () => void; lateRef: React.MutableRefObject<LateConfirm>; requestClose: () => void }) {
  const { run } = useMutations();
  const { cueId, cueTitle } = draft;
  const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null);
  const sentRef = useRef<{ cueId: string; kind: BlockKind; text: string } | null>(null);
  const latest = useRef(draft);
  useEffect(() => { latest.current = draft; });
  useEffect(() => {
    const previous = lateRef.current;
    lateRef.current = (a) => {
      setNote({ ok: true, text: a ? `${a.label}: the server confirmed it.` : "A change you made earlier was confirmed by the server." });
      // Bound to this cue's add attempt and to the exact text it sent: a move or remove confirmation, another cue, or newer typing never clears the box.
      const sent = sentRef.current, now = latest.current;
      if (a?.key === `script:add:${cueId}` && sent && sent.cueId === now.cueId && sent.kind === now.kind && sent.text === now.text) form.set({ ...now, text: "" });
    };
    return () => { lateRef.current = previous; };
  }, [lateRef, cueId, form]);
  const attempts = useAttempts();
  const base = `/api/events/${encodeURIComponent(eventId)}/records`;
  const mine = orderBlocks(blocks.filter((b) => b.cueId === cueId));
  // Busy is about THIS cue: its own add, or a move/remove of one of its blocks, that has no answer yet. Another cue's unanswered change is listed on the page but does not block this one.
  const busy = attempts.some((a) => (a.phase === "pending" || a.phase === "unknown") && (a.key === `script:add:${cueId}` || mine.some((b) => a.key.endsWith(`:${b.id}`))));
  // Every write is one bounded attempt: frozen id and text, one deadline over headers AND body, a lost or unreadable answer is UNKNOWN (never "not sent"), nothing is sent
  // again automatically, and nothing new is sent while an answer is outstanding. Only the add can be sent again on purpose, because the server recognises the same id and text.
  async function send(key: string, label: string, url: string, method: "POST" | "PATCH" | "DELETE", body: unknown, done: string, opts: { replayable?: boolean; quiet?: boolean } = {}) {
    setNote(null);
    const res = await run({ key, label: `${label} on “${cueTitle}”`, url, method, body, okMessage: done, replayable: !!opts.replayable, confirms: (j) => !!j && (j as { ok?: unknown }).ok === true,
      check: async () => { const r = await fetch(`${base}?kind=script_block`, { cache: "no-store" }); const d = await r.json(); if (!r.ok || !d.ok) throw new Error("unreadable"); const n = (d.records as Rec[]).filter((x) => x.data.cueId === cueId).length; return `The server lists ${n} script block${n === 1 ? "" : "s"} on this cue now.`; },
      stopWarning: "If you stop tracking and do it again, the change may be made twice." });
    if (res.kind === "ok") { if (!opts.quiet) setNote({ ok: true, text: done }); onChanged(); return res; }
    setNote({ ok: false, text: res.kind === "refused" && res.errors ? (Object.values(res.errors)[0] ?? res.message) : res.message });
    if (res.kind === "refused" && res.code === "conflict") onChanged();
    return res;
  }
  const move = (i: number, dir: -1 | 1) => {
    const a = mine[i], b = mine[i + dir];
    if (!a || !b) return;
    void (async () => { // swapping is TWO ordinary versioned writes, not one atomic change: if the second fails the first stays saved, and the person is told exactly that
      const r1 = await send(`script:move:${a.id}`, "Move a script block", `${base}/${a.id}`, "PATCH", { version: a.version, data: { position: i + dir } }, "Moved.", { quiet: true });
      if (r1.kind !== "ok") return;
      const r2 = await send(`script:move:${b.id}`, "Move the neighbouring script block", `${base}/${b.id}`, "PATCH", { version: b.version, data: { position: i } }, "Moved.", { quiet: true });
      if (r2.kind === "ok") setNote({ ok: true, text: "Moved." });
      else setNote({ ok: false, text: `Only half of that move was saved: the block moved, but its neighbour could not be updated${r2.kind === "unknown" ? " (no clear answer yet; see the list below)" : ""}. The order may look wrong until it is read again. Check the list, then move it again.` });
    })();
  };
  return (
      <div className="flex flex-col gap-3" data-script-editor>
        <p className="text-console-meta text-muted-2">Spoken words, technical instructions and operator-only notes are kept apart. Formatting: **bold**, *italic*, [label](https://link). Moving a block swaps it with its neighbour in two separate saves.</p>
        <ul className="flex flex-col gap-2">
          {mine.map((b, i) => (
            <li key={b.id} className="rounded-control border border-line-soft p-2">
              <div className="flex items-center gap-2"><span className="text-console-label uppercase text-muted-2">{BLOCK_LABEL[b.blockKind]}</span><span className="ml-auto flex gap-1">
                <button type="button" aria-label="Move earlier" disabled={busy || i === 0} onClick={() => move(i, -1)} className="grid h-9 w-9 place-items-center rounded-control border border-line-soft disabled:opacity-40 cursor-pointer"><ArrowUp className="h-3.5 w-3.5" /></button>
                <button type="button" aria-label="Move later" disabled={busy || i === mine.length - 1} onClick={() => move(i, 1)} className="grid h-9 w-9 place-items-center rounded-control border border-line-soft disabled:opacity-40 cursor-pointer"><ArrowDown className="h-3.5 w-3.5" /></button>
                <button type="button" aria-label="Remove this block" disabled={busy} onClick={() => void send(`script:rm:${b.id}`, "Remove a script block", `${base}/${b.id}?version=${b.version}`, "DELETE", undefined, "Removed.")} className="grid h-9 w-9 place-items-center rounded-control border border-line-soft disabled:opacity-40 cursor-pointer"><Trash2 className="h-3.5 w-3.5" /></button>
              </span></div>
              <RichText text={b.text} className="text-console-sm text-primary" />
            </li>
          ))}
          {mine.length === 0 && <li className="text-console-sm text-muted">No script on this cue yet.</li>}
        </ul>
        <form className="flex flex-col gap-2" onSubmit={(e) => {
          e.preventDefault();
          void form.submit(async (d) => {
            sentRef.current = { cueId: d.cueId, kind: d.kind, text: d.text };
            const res = await send(`script:add:${d.cueId}`, "Add a script block", base, "POST", { kind: "script_block", id: crypto.randomUUID(), data: { cueId: d.cueId, blockKind: d.kind, text: d.text, position: mine.length } }, "Added.", { replayable: true });
            if (res.kind === "ok") return { ok: true };
            return { ok: false, error: res.message, unknown: res.kind === "unknown" || res.kind === "blocked" };
          }, (sent) => ({ ...sent, text: "" }));
        }}>
          <label className="flex max-w-xs flex-col gap-1 text-console-sm text-primary">Kind
            <select className="min-h-10 rounded-control border border-line bg-surface px-2" value={draft.kind} onChange={(e) => form.set({ ...draft, kind: e.target.value as BlockKind })}><option value="spoken">Spoken words</option><option value="technical">Technical instruction</option><option value="operator_private">Operator-only note</option></select>
          </label>
          <label className="flex flex-col gap-1 text-console-sm text-primary">Text<Textarea rows={3} maxLength={2000} value={draft.text} onChange={(e) => form.set({ ...draft, text: e.target.value })} /></label>
          <WhyDisabled id="why-block" text={busy ? "Add block is unavailable: an earlier change on this cue is waiting for an answer. Check it below, or stop tracking it." : !draft.text.trim() ? "Add block is unavailable: type the text first." : null} />
          <div className="flex items-center gap-2"><Button type="submit" variant="primary" size="sm" disabled={busy || !draft.text.trim()} aria-describedby="why-block">Add block</Button>{note && <span role={note.ok ? "status" : "alert"} className={`text-console-meta ${note.ok ? "text-status-green" : "text-status-red"}`}>{note.text}</span>}</div>
        </form>
        <MutationNotices />
        <div className="flex justify-end"><Button variant="ghost" size="sm" onClick={requestClose}>Done</Button></div>
      </div>
  );
}

/** Says what state the script text is in, so a missing block is never mistaken for an empty script. */
export function ScriptLoadNote({ load, onRetry }: { load: BlocksLoad; onRetry: () => void }) {
  if (load.s === "loading") return <p role="status" className="px-6 pb-2 text-console-meta text-muted-2 print:hidden">Loading script text…</p>;
  if (load.s === "error") return <p role="alert" className="px-6 pb-4 text-console-meta text-status-red print:hidden">Couldn&apos;t load the script text, so blocks may be missing. The cues above are unchanged. <button type="button" className="underline cursor-pointer" onClick={onRetry}>Try again</button></p>;
  if (load.s === "ready" && load.refreshError) return <p role="status" className="px-6 pb-4 text-console-meta text-status-orange print:hidden" data-script-refresh-error>Couldn&apos;t refresh the script text. What is shown is from the last time it loaded and may be out of date. <button type="button" className="underline cursor-pointer" onClick={onRetry}>Try again</button></p>;
  if (load.s === "off") return <p className="px-6 pb-2 text-console-meta text-muted-2 print:hidden">Script blocks aren&apos;t enabled on this database yet.</p>;
  return null;
}
