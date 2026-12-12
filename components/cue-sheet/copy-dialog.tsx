"use client";

import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Modal } from "@/components/ui/modal";
import { AttemptsFor, useMutations } from "@/components/cue-sheet/mutation-context";
import { checkShowCueCount } from "@/lib/plan/mutation-checks";

export interface CopyRequest { cueIds?: string[]; sectionId?: string; label: string }
interface Effect { sentence: string; warnings?: string[]; versions?: Record<string, number> }
type Mode = "copy" | "move" | "delete";
type Step = { s: "choose" } | { s: "checking" } | { s: "preview"; effect: Effect; targetLabel: string } | { s: "copying" } | { s: "done"; text: string } | { s: "unknown"; text: string } | { s: "error"; text: string };

// Copy cues, or a whole section, to any show of this event (KF-060/061). Two steps: the exact effect first, nothing written; then confirm. The result is
// new draft cues with their own identities; the originals never change.
export function CopyDialog({ eventId, request, shows, defaultShowId, onClose, onCopied }: { eventId: string; request: CopyRequest | null; shows: { id: string; label: string }[]; defaultShowId: string; onClose: () => void; onCopied: (targetShowId: string) => void }) {
  const [mode, setMode] = useState<Mode>("copy");
  const [target, setTarget] = useState(defaultShowId);
  const [step, setStep] = useState<Step>({ s: "choose" });
  const { run } = useMutations();
  useEffect(() => { setTarget(defaultShowId); setMode("copy"); setStep({ s: "choose" }); }, [request, defaultShowId]); // eslint-disable-line react-hooks/set-state-in-effect
  if (!request) return null;
  // Copy keeps its own route. Move and delete are GROUP operations done by one database transaction (/cues/group): the preview returns each cue's version, and the confirm sends them back so
  // that nothing is changed if any cue changed meanwhile. If that database step is not installed the server answers 501 and nothing is written.
  const grouped = mode !== "copy";
  const url = `/api/events/${encodeURIComponent(eventId)}/cues/${grouped ? "group" : "copy"}`;
  const body = (confirm: boolean) => JSON.stringify(grouped
    ? { action: mode, ...(request.sectionId ? { sourceSectionId: request.sectionId } : { cueIds: request.cueIds }), ...(mode === "move" ? { targetSessionId: target } : {}), ...(confirm && step.s !== "choose" && "effect" in step && step.effect.versions ? { versions: step.effect.versions } : {}), confirm }
    : { ...(request.sectionId ? { sourceSectionId: request.sectionId } : { sourceIds: request.cueIds }), targetSessionId: target, confirm });
  const post = (confirm: boolean) => fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: body(confirm), signal: AbortSignal.timeout(15_000) }).then((r) => r.json().then((d) => ({ r, d })));
  const check = async () => {
    setStep({ s: "checking" });
    try {
      const { r, d } = await post(false);
      setStep(r.ok && d.ok ? { s: "preview", effect: d.effect, targetLabel: d.targetLabel ?? "" } : { s: "error", text: d.error ?? "Couldn't check that." });
    } catch { setStep({ s: "error", text: "Couldn't reach the server, or it didn't answer in time. This was only a preview: nothing was copied." }); }
  };
  // The copy goes through the shared bounded lifecycle (R1 F5): one deadline over headers and body, an answer that is lost or unreadable is UNKNOWN (never "nothing was copied"),
  // nothing is sent again automatically, and a second press while it has no confirmed answer is refused. A copy is not safe to repeat blindly, so there is no replay.
  const confirmCopy = async () => {
    setStep({ s: "copying" });
    const showLabel = shows.find((x) => x.id === target)?.label ?? "the target show";
    const res = await run({
      key: `copy:${mode}:${target}:${request.sectionId ?? (request.cueIds ?? []).join(",")}`, label: `${mode === "copy" ? "Copy" : mode === "move" ? "Move" : "Delete"} ${request.label}${mode === "delete" ? "" : ` to ${showLabel}`}`, url, method: "POST",
      body: JSON.parse(body(true)), okMessage: "Done.", confirms: (j) => !!j && (j as { ok?: unknown }).ok === true && (Array.isArray((j as { created?: unknown }).created) || Array.isArray((j as { moved?: unknown }).moved)),
      check: checkShowCueCount(eventId, target, mode === "copy" ? "Copy" : mode === "move" ? "Move" : "Delete"), stopWarning: `If you stop tracking and ${mode} again, it may be done twice or fail because it already happened. Look at the shows first.`,
    });
    if (res.kind === "ok") { setStep({ s: "done", text: mode === "copy" ? `Copied to ${showLabel} as new drafts.` : mode === "move" ? `Moved to ${showLabel}. The cues kept their identities.` : "Deleted together. They are in Deleted cues if you need them back." }); onCopied(target); }
    else if (res.kind === "refused" || res.kind === "blocked") setStep({ s: "error", text: res.message });
    else setStep({ s: "unknown", text: `${res.message} Nothing is sent again automatically. The page shows what is waiting and lets you check the show.` });
  };
  return (
    <Modal open onClose={onClose} title={`Copy ${request.label}`} size="md">
      <div className="flex flex-col gap-3" data-copy-dialog>
        <fieldset className="flex flex-wrap gap-3 text-console-sm text-primary" disabled={step.s === "copying" || step.s === "done"}>
          <legend className="mb-1 text-console-label uppercase tracking-wide text-muted-2">What to do</legend>
          {([["copy", "Copy a duplicate"], ["move", "Move (cut and paste)"], ["delete", "Delete together"]] as const).map(([m, t]) => <label key={m} className="flex min-h-9 items-center gap-2"><input type="radio" name="group-mode" checked={mode === m} onChange={() => { setMode(m); setStep({ s: "choose" }); }} />{t}</label>)}
        </fieldset>
        {mode !== "delete" && <label className="flex flex-col gap-1 text-console-sm text-primary">
          {mode === "move" ? "Move into" : "Copy into"}
          <select className="min-h-10 rounded-control border border-line bg-surface px-2 text-console-sm" value={target} onChange={(e) => { setTarget(e.target.value); setStep({ s: "choose" }); }} disabled={step.s === "copying" || step.s === "done"}>
            {shows.map((s) => <option key={s.id} value={s.id}>{s.label}</option>)}
          </select>
        </label>}
        <AttemptsFor prefix="copy:" />
        {step.s === "preview" && <div role="status" className="text-console-sm text-muted" data-group-effect><p>{step.effect.sentence}</p>{(step.effect.warnings ?? []).map((w, i) => <p key={i} className="mt-1 text-status-orange">{w}</p>)}</div>}
        {step.s === "done" && <p className="text-console-sm text-status-green" role="status">{step.text}</p>}
        {step.s === "unknown" && <p className="text-console-sm text-status-orange" role="alert">{step.text}</p>}
        {step.s === "error" && <p className="text-console-sm text-status-red" role="alert">{step.text}</p>}
        <div className="flex justify-end gap-2">
          <Button variant="ghost" size="sm" onClick={onClose}>{step.s === "done" || step.s === "unknown" ? "Close" : "Cancel"}</Button>
          {(step.s === "choose" || step.s === "error" || step.s === "checking") && <Button variant="primary" size="sm" disabled={step.s === "checking"} onClick={() => void check()}>{step.s === "checking" ? "Checking…" : mode === "copy" ? "See what will be copied" : "See what will happen"}</Button>}
          {(step.s === "preview" || step.s === "copying") && <Button variant="primary" size="sm" disabled={step.s === "copying"} onClick={() => void confirmCopy()}>{step.s === "copying" ? "Working…" : mode === "copy" ? "Copy" : mode === "move" ? "Move" : "Delete"}</Button>}
        </div>
      </div>
    </Modal>
  );
}
