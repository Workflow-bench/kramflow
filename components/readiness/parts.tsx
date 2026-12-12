"use client";

import { useEffect, useId, useMemo } from "react";
import { FormModal, type FormDraft, type SaveAnswer } from "@/components/readiness/use-form-draft";
import { useDirtyClose } from "@/components/ui/dirty-close";
import { AttemptStatus, useAttempt } from "@/components/cue-sheet/mutation-context";
import { intentKey } from "@/lib/use-readiness";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { FormField } from "@/components/ui/form-field";
import { Input } from "@/components/ui/input";
import { Modal } from "@/components/ui/modal";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";
import {
  CRITICALITIES, KIND_LABEL, REQUIREMENT_KINDS, SPECIALIST_STAGES, STAGES, STAGE_LABEL, STATE_LABEL, ageLabel, requiredStage,
  type Assignment, type Criticality, type Evaluation, type MediaAsset, type Outcome, type ReadinessState, type Requirement, type RequirementKind,
} from "@/lib/domain/requirements";
import type { EventClock } from "@/lib/event-context";

// ---- Shared pieces for every readiness screen ------------------------------------------------------------------------------------------
const TONE: Record<ReadinessState, "green" | "blue" | "orange" | "red" | "accent" | "muted"> = {
  ready: "green", assigned: "blue", short: "orange", stale: "orange", needed: "red", flagged: "red", unknown: "muted", overridden: "accent",
};

/** The state in words AND colour. Never a bare green: "Ready" appears only when a named person confirmed the required step and the evidence is current. */
export function StateChip({ state, className }: { state: ReadinessState; className?: string }) {
  return (
    <Badge tone={TONE[state]} dot className={className}>
      <span data-state={state}>{STATE_LABEL[state]}</span>
    </Badge>
  );
}

export function NativeSelect({ value, onChange, children, ...rest }: { value: string; onChange: (v: string) => void; children: React.ReactNode } & Omit<React.SelectHTMLAttributes<HTMLSelectElement>, "onChange" | "value">) {
  return (
    <select
      {...rest}
      value={value}
      onChange={(e) => onChange(e.target.value)}
      className={cn("w-full rounded-control bg-background border border-line-field text-primary px-3 py-2 text-base sm:text-console-sm min-h-[2.5rem] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent", rest.className)}
    >
      {children}
    </select>
  );
}

/** "Sun 1 Nov, 8:00 AM Asia/Kolkata": the zone is always printed, because a call time without its zone is a guess. */
export function whenLabel(iso: string | null | undefined, clock: EventClock): string {
  if (!iso) return "Not set";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "Not set";
  const tz = clock.timezone;
  const day = new Intl.DateTimeFormat("en-US", { timeZone: tz, weekday: "short", day: "numeric", month: "short" }).format(d);
  const time = new Intl.DateTimeFormat("en-US", { timeZone: tz, hour: "numeric", minute: "2-digit", hour12: clock.timeFormat === "12h" }).format(d);
  return `${day}, ${time}${tz ? ` ${tz}` : ""}`;
}

/** Just the time of day, in the event's zone. */
export function timeLabel(iso: string, clock: EventClock): string {
  return new Intl.DateTimeFormat("en-US", { timeZone: clock.timezone, hour: "numeric", minute: "2-digit", hour12: clock.timeFormat === "12h" }).format(new Date(iso));
}

/** datetime-local value (event wall time) -> ISO instant, and back. The event's own zone, not the browser's. */
export function wallToIso(local: string, tz: string | undefined): string | null {
  if (!local) return null;
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/.exec(local);
  if (!m) return null;
  const asUtc = Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5]);
  if (!tz) return new Date(local).toISOString();
  // Find the offset of tz at that wall time (two passes handle a DST edge well enough for planning times).
  let guess = asUtc;
  for (let i = 0; i < 2; i++) {
    const parts = new Intl.DateTimeFormat("en-US", { timeZone: tz, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" }).formatToParts(new Date(guess));
    const g = (t: string) => +(parts.find((p) => p.type === t)?.value ?? 0);
    const seen = Date.UTC(g("year"), g("month") - 1, g("day"), g("hour"), g("minute"));
    guess += asUtc - seen;
  }
  return new Date(guess).toISOString();
}
export function isoToWall(iso: string | null | undefined, tz: string | undefined): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const parts = new Intl.DateTimeFormat("en-US", { timeZone: tz, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" }).formatToParts(d);
  const g = (t: string) => parts.find((p) => p.type === t)?.value ?? "00";
  return `${g("year")}-${g("month")}-${g("day")}T${g("hour")}:${g("minute")}`;
}

export function ProvenanceLine({ e }: { e: Evaluation }) {
  const p = e.provenance;
  return (
    <span className={cn("text-console-meta", p.kind === "stale-source" || p.kind === "never-synced" || p.kind === "source-unknown" ? "text-status-orange" : "text-muted-2")}>
      {p.label}
      {p.url && (
        <>
          {" · "}
          <a href={p.url} target="_blank" rel="noopener noreferrer" className="underline underline-offset-2 hover:text-primary">Open the source record</a>
        </>
      )}
    </span>
  );
}

export function ConfirmedLine({ e, nowMs }: { e: Evaluation; nowMs: number }) {
  if (!e.lastConfirmed) return <span className="text-console-meta text-muted-2">Nobody has confirmed this.</span>;
  const age = ageLabel(Math.max(0, (nowMs - Date.parse(e.lastConfirmed.at)) / 60_000));
  return (
    <span className="text-console-meta text-muted-2">
      {STAGE_LABEL[e.lastConfirmed.stage] ?? e.lastConfirmed.stage} confirmed by {e.lastConfirmed.actorName}, {age} ago{e.lastConfirmed.planVersion !== null ? ` (plan version ${e.lastConfirmed.planVersion})` : ""}
    </span>
  );
}

// ---- Assertion dialog: confirm, flag, or accept an exception -------------------------------------------------------------------------
export interface AssertSubmit {
  stage: string;
  outcome: Outcome;
  note: string | null;
  expiresAt: string | null;
  assignmentId: string | null;
}

export interface AssertDraft {
  action: "confirmed" | "flagged" | "override";
  stage: string | null;
  note: string;
  expires: string;
  asg: string;
  /** Bumped on every edit: an attempt clears only the revision it sent. */
  rev: number;
}
export const emptyAssertDraft = (stage?: string): AssertDraft => ({ action: "confirmed", stage: stage ?? null, note: "", expires: "", asg: "", rev: 0 });

export function AssertDialog({
  open, onClose, dirty, setAsk, requirement, evaluation, assignments, perm, userId, draft, setDraft, busy, error, staleView, onReopen, onSubmit, clock,
}: {
  open: boolean;
  onClose: () => void;
  /** Typed or chosen here and not sent, with no attempt tracked for it: leaving asks first. */
  dirty: boolean;
  /** Browser Back asks the same discard question through this. */
  setAsk: (ask: (() => void) | null) => void;
  requirement: Requirement | null;
  evaluation: Evaluation | null;
  assignments: Assignment[];
  perm: { assert: boolean; specialist: boolean; override: boolean } | null;
  userId: string;
  /** Held by the caller so a half-written reason survives closing the dialog while the attempt has no confirmed outcome. */
  draft: AssertDraft;
  setDraft: (d: AssertDraft) => void;
  busy: boolean;
  error: string | null;
  /** What changed since this dialog was opened (null = nothing): the statement is not sent from a view that is out of date. */
  staleView: string | null;
  onReopen: () => void;
  onSubmit: (s: AssertSubmit) => void;
  clock: EventClock;
}) {
  const { action, note, expires, asg } = draft;
  const noteId = useId();
  const { requestClose, guard } = useDirtyClose(dirty, onClose);
  useEffect(() => { setAsk(requestClose); return () => setAsk(null); }, [setAsk, requestClose]);
  const stages = useMemo(() => (requirement ? STAGES[requirement.kind] : []), [requirement]);
  const chosen = draft.stage ?? (requirement ? requiredStage(requirement) : "");
  const effectiveStage = action === "override" ? "override" : chosen;
  const attempt = useAttempt(requirement ? intentKey({ op: "assert", requirementId: requirement.id, stage: effectiveStage, assignmentId: action === "override" ? null : asg || null, outcome: action }) : "none");
  if (!requirement || !evaluation || !perm) return null;
  const set = (p: Partial<AssertDraft>) => setDraft({ ...draft, ...p });
  const isOwner = requirement.ownerUserId === userId;
  const canConfirmStage = !SPECIALIST_STAGES.has(chosen) || perm.specialist || isOwner;
  const canConfirm = perm.assert || isOwner;
  const noteRequired = action !== "confirmed";
  const noteOk = !noteRequired || note.trim().length >= 3;
  const unresolved = !!attempt && (attempt.phase === "pending" || attempt.phase === "unknown");
  const blockedReason =
    action === "confirmed" ? (!canConfirm ? "You can't confirm this." : !canConfirmStage ? "Only the named owner or a specialist can confirm this step." : null)
    : action === "flagged" ? (!canConfirm ? "You can't raise a flag on this." : null)
    : !perm.override ? "Only someone authorised to accept exceptions can do that." : null;
  return (
    <>
    <Modal open={open} onClose={requestClose} title={requirement.title} size="md">
      <form
        className="flex flex-col gap-4"
        onSubmit={(e) => {
          e.preventDefault();
          if (blockedReason || !noteOk || unresolved || staleView) return;
          onSubmit({ stage: effectiveStage, outcome: action, note: note.trim() || null, expiresAt: action === "override" && expires ? wallToIso(expires, clock.timezone) : null, assignmentId: action === "override" ? null : asg || null });
        }}
      >
        <div className="flex flex-col gap-1 text-console-meta text-muted-2">
          <span>{KIND_LABEL[requirement.kind]} · {requirement.criticality}{requirement.ownerName ? ` · owner ${requirement.ownerName}` : ""}</span>
          <span className="flex items-center gap-2"><StateChip state={evaluation.state} /> <span>{evaluation.reasons[0]}</span></span>
        </div>
        <fieldset className="flex flex-col gap-2">
          <legend className="text-console-meta text-muted-2 mb-1">What are you stating?</legend>
          {([
            ["confirmed", "I confirm this step is done"],
            ["flagged", "I'm flagging a problem"],
            ...(perm.override ? ([["override", "Accept this as a known exception"]] as const) : []),
          ] as const).map(([v, label]) => (
            <label key={v} className="flex items-center gap-2 text-console-sm text-primary cursor-pointer">
              <input type="radio" name="assert-action" checked={action === v} onChange={() => set({ action: v })} /> {label}
            </label>
          ))}
        </fieldset>
        {action !== "override" && (
          <FormField label="Which step">
            <NativeSelect value={chosen} onChange={(v) => set({ stage: v })} aria-label="Which step">
              {stages.map((s) => (
                <option key={s} value={s}>{STAGE_LABEL[s] ?? s}{SPECIALIST_STAGES.has(s) ? " (specialist)" : ""}</option>
              ))}
            </NativeSelect>
          </FormField>
        )}
        {assignments.length > 0 && action !== "override" && (
          <FormField label="About">
            <NativeSelect value={asg} onChange={(v) => set({ asg: v })} aria-label="About">
              <option value="">{assignments.length > 1 ? `Everyone assigned now (${assignments.length}), not later additions` : "The requirement as a whole"}</option>
              {assignments.map((a) => (<option key={a.id} value={a.id}>{a.label} only</option>))}
            </NativeSelect>
          </FormField>
        )}
        <div className="flex flex-col gap-1.5">
          <label htmlFor={noteId} className="text-console-meta text-muted-2">{action === "flagged" ? "What is the problem?" : action === "override" ? "Why is this accepted?" : "Note (optional)"}</label>
          <Textarea id={noteId} rows={3} value={note} maxLength={500} onChange={(e) => set({ note: e.target.value })} aria-required={noteRequired} />
        </div>
        {action === "override" && (
          <>
            <FormField label={`Accepted until (optional, ${clock.timezone ?? "event time"})`}>
              <Input type="datetime-local" value={expires} onChange={(e) => set({ expires: e.target.value })} />
            </FormField>
            <p className="text-console-meta text-muted-2">This records that you accepted a known exception. It does not make the requirement ready and it is not a safety approval.</p>
          </>
        )}
        {staleView && (
          <div role="alert" data-stale-view className="flex flex-col gap-1.5 text-console-meta text-status-orange">
            <p>{staleView}</p>
            <div><Button type="button" variant="secondary" size="sm" onClick={onReopen}>Look at the current version</Button></div>
          </div>
        )}
        {attempt && <AttemptStatus attempt={attempt} compact />}
        {(blockedReason || error) && !attempt && !staleView && <p role="alert" className="text-console-meta text-status-red">{blockedReason ?? error}</p>}
        {blockedReason && attempt && <p role="alert" className="text-console-meta text-status-red">{blockedReason}</p>}
        <p className="text-console-meta text-muted-2">Recorded as you, now, against the current plan. Statements are never edited; a later one replaces an earlier one.</p>
        <div className="flex justify-end gap-2">
          <Button type="button" variant="ghost" onClick={unresolved ? onClose : requestClose}>{unresolved ? "Close (it stays tracked)" : "Cancel"}</Button>
          <Button type="submit" variant="primary" disabled={busy || !!blockedReason || !noteOk || unresolved || !!staleView}>{action === "confirmed" ? "Confirm" : action === "flagged" ? "Flag the problem" : "Accept the exception"}</Button>
        </div>
      </form>
    </Modal>
    {guard}
    </>
  );
}

// ---- Requirement dialog ---------------------------------------------------------------------------------------------------------------
export interface RequirementDraft {
  id: string;
  expectedVersion: number | null;
  kind: RequirementKind;
  level: "event" | "show" | "section" | "cue";
  scopeId: string;
  title: string;
  quantity: number;
  criticality: Criticality;
  department: string;
  ownerName: string;
  ownerUserId: string;
  location: string;
  windowStart: string;
  windowEnd: string;
  requiredStage: string;
  staleAfterMinutes: string;
  mediaAssetId: string;
  stage: string;
  mic: string;
  escort: string;
  holding: string;
  transition: string;
  directions: string;
  scriptVersion: string;
  sourceSystem: string;
  sourceRef: string;
  sourceUrl: string;
  sourceSyncedAt: string;
}

export function RequirementDialog({
  form, shows, sections, cues, media, busy, onSave, clock, userId, canNameOwner,
}: {
  form: FormDraft<RequirementDraft>;
  shows: { id: string; label: string }[];
  sections: { id: string; label: string }[];
  cues: { id: string; label: string }[];
  media: MediaAsset[];
  busy: boolean;
  /** Run the save command for the draft being submitted; the dialog settles itself from the answer (see use-form-draft). */
  onSave: (draft: RequirementDraft) => Promise<SaveAnswer>;
  clock: EventClock;
  userId: string;
  /** Naming the account that owns a requirement unlocks specialist steps, so only those who hold that right may. */
  canNameOwner: boolean;
}) {
  const draft = form.draft;
  if (!draft) return null;
  const setDraft = form.set;
  const error = form.error;
  const set = <K extends keyof RequirementDraft>(k: K, v: RequirementDraft[K]) => setDraft({ ...draft, [k]: v });
  const valid = draft.title.trim() !== "" && (draft.level === "event" || draft.scopeId !== "");
  return (
    <FormModal form={form} title={draft.expectedVersion === null ? "Add a requirement" : "Edit requirement"} size="lg">
      {(requestClose) => (
      <form className="flex flex-col gap-4" onSubmit={(e) => { e.preventDefault(); if (valid) void form.submit(onSave); }}>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <FormField label="Kind">
            <NativeSelect value={draft.kind} onChange={(v) => set("kind", v as RequirementKind)} aria-label="Kind">
              {REQUIREMENT_KINDS.map((k) => (<option key={k} value={k}>{KIND_LABEL[k]}</option>))}
            </NativeSelect>
          </FormField>
          <FormField label="How critical">
            <NativeSelect value={draft.criticality} onChange={(v) => set("criticality", v as Criticality)} aria-label="How critical">
              {CRITICALITIES.map((c) => (<option key={c} value={c}>{c[0].toUpperCase() + c.slice(1)}</option>))}
            </NativeSelect>
          </FormField>
        </div>
        <FormField label={draft.kind === "role" ? "Role" : "What is needed"}>
          <Input value={draft.title} maxLength={160} onChange={(e) => set("title", e.target.value)} placeholder={draft.kind === "role" ? "Camera operator" : "Wireless handheld mic"} />
        </FormField>
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
          <FormField label="Applies to">
            <NativeSelect value={draft.level} onChange={(v) => setDraft({ ...draft, level: v as RequirementDraft["level"], scopeId: "" })} aria-label="Applies to">
              <option value="event">The whole event</option>
              <option value="show">One show</option>
              <option value="section">One section of a show</option>
              <option value="cue">One cue</option>
            </NativeSelect>
          </FormField>
          {draft.level !== "event" && (
            <FormField label={draft.level === "show" ? "Which show" : draft.level === "section" ? "Which section" : "Which cue"} className="sm:col-span-2">
              <NativeSelect value={draft.scopeId} onChange={(v) => set("scopeId", v)} aria-label={draft.level === "show" ? "Which show" : draft.level === "section" ? "Which section" : "Which cue"}>
                <option value="">Choose…</option>
                {(draft.level === "show" ? shows : draft.level === "section" ? sections : cues).map((o) => (<option key={o.id} value={o.id}>{o.label}</option>))}
              </NativeSelect>
            </FormField>
          )}
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
          <FormField label={draft.kind === "role" ? "People needed" : "Quantity"}>
            <Input type="number" min={1} max={500} value={draft.quantity} onChange={(e) => set("quantity", Math.max(1, Math.floor(Number(e.target.value) || 1)))} />
          </FormField>
          <FormField label="Department">
            <Input value={draft.department} maxLength={80} onChange={(e) => set("department", e.target.value)} placeholder="Audio" />
          </FormField>
          <FormField label="Accountable owner">
            <Input value={draft.ownerName} maxLength={120} onChange={(e) => set("ownerName", e.target.value)} placeholder="Name" />
            {canNameOwner && (
              <label className="flex items-center gap-2 text-console-meta text-muted-2 mt-1 cursor-pointer">
                <input type="checkbox" checked={draft.ownerUserId === userId && userId !== ""} onChange={(e) => set("ownerUserId", e.target.checked ? userId : "")} />
                I am the owner (I can then confirm specialist steps)
              </label>
            )}
          </FormField>
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
          <FormField label="Where"><Input value={draft.location} maxLength={160} onChange={(e) => set("location", e.target.value)} placeholder="Stage left" /></FormField>
          <FormField label={`Needed from (${clock.timezone ?? "event time"})`}><Input type="datetime-local" value={draft.windowStart} onChange={(e) => set("windowStart", e.target.value)} /></FormField>
          <FormField label="Needed until"><Input type="datetime-local" value={draft.windowEnd} onChange={(e) => set("windowEnd", e.target.value)} /></FormField>
        </div>
        {draft.kind === "media" && (
          <FormField label="Linked file">
            <NativeSelect value={draft.mediaAssetId} onChange={(v) => set("mediaAssetId", v)} aria-label="Linked file">
              <option value="">No file linked yet</option>
              {media.filter((m) => !m.removedAt).map((m) => (<option key={m.id} value={m.id}>{m.name} (version {m.version})</option>))}
            </NativeSelect>
          </FormField>
        )}
        {draft.kind === "person" && (
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <FormField label="Stage / entrance"><Input value={draft.stage} maxLength={200} onChange={(e) => set("stage", e.target.value)} /></FormField>
            <FormField label="Mic"><Input value={draft.mic} maxLength={200} onChange={(e) => set("mic", e.target.value)} placeholder="Lavalier" /></FormField>
            <FormField label="Escort"><Input value={draft.escort} maxLength={200} onChange={(e) => set("escort", e.target.value)} /></FormField>
            <FormField label="Holding area / green room"><Input value={draft.holding} maxLength={200} onChange={(e) => set("holding", e.target.value)} /></FormField>
            <FormField label="Transition (what happens just before)"><Input value={draft.transition} maxLength={200} onChange={(e) => set("transition", e.target.value)} placeholder="Walk on after the video ends" /></FormField>
            <FormField label="Directions for the presenter"><Input value={draft.directions} maxLength={200} onChange={(e) => set("directions", e.target.value)} placeholder="Shown to the presenter; keep caller notes out" /></FormField>
            <FormField label="Script / slides version"><Input value={draft.scriptVersion} maxLength={200} onChange={(e) => set("scriptVersion", e.target.value)} /></FormField>
          </div>
        )}
        <details className="rounded-control border border-line-soft px-3 py-2">
          <summary className="cursor-pointer text-console-sm text-muted">How it is checked and where it comes from</summary>
          <div className="mt-3 grid grid-cols-1 sm:grid-cols-2 gap-4">
            <FormField label="Step that makes it ready">
              <NativeSelect value={draft.requiredStage} onChange={(v) => set("requiredStage", v)} aria-label="Step that makes it ready">
                <option value="">{STAGE_LABEL[requiredStage({ kind: draft.kind, requiredStage: null })]} (usual)</option>
                {STAGES[draft.kind].map((s) => (<option key={s} value={s}>{STAGE_LABEL[s]}</option>))}
              </NativeSelect>
            </FormField>
            <FormField label="A confirmation goes out of date after (minutes)"><Input type="number" min={5} value={draft.staleAfterMinutes} onChange={(e) => set("staleAfterMinutes", e.target.value)} placeholder="1440" /></FormField>
            <FormField label="Source system (leave empty if entered by hand)"><Input value={draft.sourceSystem} maxLength={80} onChange={(e) => set("sourceSystem", e.target.value)} /></FormField>
            <FormField label="Source reference"><Input value={draft.sourceRef} maxLength={200} onChange={(e) => set("sourceRef", e.target.value)} /></FormField>
            <FormField label="Link to the source record"><Input type="url" value={draft.sourceUrl} maxLength={500} onChange={(e) => set("sourceUrl", e.target.value)} /></FormField>
            <FormField label="Source last read"><Input type="datetime-local" value={draft.sourceSyncedAt} onChange={(e) => set("sourceSyncedAt", e.target.value)} /></FormField>
          </div>
        </details>
        {error && <p role="alert" className="text-console-meta text-status-red">{error}</p>}
        <div className="flex justify-end gap-2">
          <Button type="button" variant="ghost" onClick={requestClose}>Cancel</Button>
          <Button type="submit" variant="primary" disabled={busy || !valid}>{draft.expectedVersion === null ? "Add requirement" : "Save changes"}</Button>
        </div>
      </form>
      )}
    </FormModal>
  );
}

export function emptyDraft(id: string, kind: RequirementKind = "resource", level: RequirementDraft["level"] = "event", scopeId = ""): RequirementDraft {
  return { id, expectedVersion: null, kind, level, scopeId, title: "", quantity: 1, criticality: "critical", department: "", ownerName: "", ownerUserId: "", location: "", windowStart: "", windowEnd: "", requiredStage: "", staleAfterMinutes: "", mediaAssetId: "", stage: "", mic: "", escort: "", holding: "", transition: "", directions: "", scriptVersion: "", sourceSystem: "", sourceRef: "", sourceUrl: "", sourceSyncedAt: "" };
}

export function draftFrom(r: Requirement, clock: EventClock): RequirementDraft {
  return {
    id: r.id, expectedVersion: r.version, kind: r.kind, level: r.scope.level, scopeId: r.scope.id ?? "", title: r.title, quantity: r.quantity, criticality: r.criticality, department: r.department ?? "", ownerName: r.ownerName ?? "", ownerUserId: r.ownerUserId ?? "",
    location: r.location ?? "", windowStart: isoToWall(r.windowStart, clock.timezone), windowEnd: isoToWall(r.windowEnd, clock.timezone), requiredStage: r.requiredStage ?? "", staleAfterMinutes: r.staleAfterMinutes ? String(r.staleAfterMinutes) : "",
    mediaAssetId: r.mediaAssetId ?? "", stage: r.details.stage ?? "", mic: r.details.mic ?? "", escort: r.details.escort ?? "", holding: r.details.holding ?? "", transition: r.details.transition ?? "", directions: r.details.directions ?? "", scriptVersion: r.details.scriptVersion ?? "",
    sourceSystem: r.source.system ?? "", sourceRef: r.source.ref ?? "", sourceUrl: r.source.url ?? "", sourceSyncedAt: isoToWall(r.source.syncedAt, clock.timezone),
  };
}

export function commandFrom(d: RequirementDraft, clock: EventClock): Record<string, unknown> {
  const details: Record<string, string> = {};
  if (d.kind === "person") for (const k of ["stage", "mic", "escort", "holding", "transition", "directions", "scriptVersion"] as const) if (d[k].trim()) details[k] = d[k].trim();
  return {
    op: "requirement.save", id: d.id, expectedVersion: d.expectedVersion, level: d.level, scopeId: d.level === "event" ? null : d.scopeId, kind: d.kind, title: d.title, quantity: d.quantity, criticality: d.criticality,
    department: d.department || null, ownerName: d.ownerName || null, ownerUserId: d.ownerUserId || null, location: d.location || null, windowStart: wallToIso(d.windowStart, clock.timezone), windowEnd: wallToIso(d.windowEnd, clock.timezone),
    staleAfterMinutes: d.staleAfterMinutes ? Number(d.staleAfterMinutes) : null, requiredStage: d.requiredStage || null, mediaAssetId: d.kind === "media" && d.mediaAssetId ? d.mediaAssetId : null, details,
    source: { system: d.sourceSystem || null, ref: d.sourceRef || null, url: d.sourceUrl || null, syncedAt: wallToIso(d.sourceSyncedAt, clock.timezone), updatedAt: null, unknown: false },
  };
}
