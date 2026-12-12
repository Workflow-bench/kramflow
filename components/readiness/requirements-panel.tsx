"use client";

import { useMemo, useState } from "react";
import { Plus } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { FormField } from "@/components/ui/form-field";
import { Input } from "@/components/ui/input";
import { KIND_LABEL, STAGE_LABEL, activeAssignments, callState, CALL_LABEL, type Assignment, type Requirement, type RequirementKind } from "@/lib/domain/requirements";
import { newId } from "@/lib/use-readiness";
import { FormModal, useFormDraft, type FormDraft, uncertainCode } from "@/components/readiness/use-form-draft";
import { useAssertFlow, useNotify, type Env } from "@/components/readiness/env";
import {
  ConfirmedLine, NativeSelect, ProvenanceLine, RequirementDialog, StateChip, commandFrom, draftFrom, emptyDraft, isoToWall, whenLabel, wallToIso, type RequirementDraft,
} from "@/components/readiness/parts";

// ---- Assignment dialog: who or what fills a need, and (for people) their call -------------------------------------------------------------
export interface AssignDraft {
  id: string;
  expectedVersion: number | null;
  requirementId: string;
  label: string;
  mode: "internal" | "manual" | "external";
  personId: string;
  callTime: string;
  callLocation: string;
  releaseTime: string;
  sourceSystem: string;
  sourceUrl: string;
}

export function AssignDialog({ env, req, form }: { env: Env; req: Requirement | null; form: FormDraft<AssignDraft> }) {
  const notify = useNotify();
  const draft = form.draft;
  if (!req || !draft) return null;
  const setDraft = form.set;
  const error = form.error;
  const set = <K extends keyof AssignDraft>(k: K, v: AssignDraft[K]) => setDraft({ ...draft, [k]: v });
  const people = env.snap.people.filter((p) => !p.removedAt);
  const isPeople = req.kind === "role" || req.kind === "person";
  const valid = draft.label.trim() !== "";
  return (
    <FormModal form={form} title={`${draft.expectedVersion === null ? "Assign to" : "Edit assignment for"} ${req.title}`} size="md">
      {(requestClose) => (
      <form
        className="flex flex-col gap-4"
        onSubmit={(e) => {
          e.preventDefault();
          if (!valid) return;
          void form.submit(async (d) => {
            const r = await env.run({
              op: "assignment.save", id: d.id, expectedVersion: d.expectedVersion, requirementId: req.id, label: d.label, personId: d.personId || null, mode: d.mode,
              source: { system: d.mode === "external" ? d.sourceSystem || null : null, ref: null, url: d.mode === "external" ? d.sourceUrl || null : null, syncedAt: null, updatedAt: null, unknown: false },
              callTime: wallToIso(d.callTime, env.clock.timezone), callLocation: d.callLocation || null, releaseTime: wallToIso(d.releaseTime, env.clock.timezone),
            });
            if (r.ok) { notify(r, "Saved. An assignment is a booking, not a confirmation of readiness."); return { ok: true }; }
            return { ok: false, error: r.error, unknown: uncertainCode(r) };
          });
        }}
      >
        {isPeople && people.length > 0 && (
          <FormField label="Person from the crew list">
            <NativeSelect value={draft.personId} onChange={(v) => setDraft({ ...draft, personId: v, label: v ? people.find((p) => p.id === v)?.name ?? draft.label : draft.label, mode: v ? "internal" : draft.mode })} aria-label="Person from the crew list">
              <option value="">Not on the list</option>
              {people.map((p) => (<option key={p.id} value={p.id}>{p.name}{p.department ? ` (${p.department})` : ""}</option>))}
            </NativeSelect>
          </FormField>
        )}
        <FormField label={isPeople ? "Name" : "What fills it"}><Input value={draft.label} maxLength={160} onChange={(e) => set("label", e.target.value)} placeholder={isPeople ? "Ana" : "Mic 7, or hire from Acme Audio"} /></FormField>
        <FormField label="How it is held">
          <NativeSelect value={draft.mode} onChange={(v) => set("mode", v as AssignDraft["mode"])} aria-label="How it is held">
            <option value="manual">Entered by hand</option>
            <option value="external">From another system or supplier</option>
            <option value="internal">A person on the crew list</option>
          </NativeSelect>
        </FormField>
        {draft.mode === "external" && (
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <FormField label="System or supplier"><Input value={draft.sourceSystem} maxLength={80} onChange={(e) => set("sourceSystem", e.target.value)} /></FormField>
            <FormField label="Link to the record"><Input type="url" value={draft.sourceUrl} maxLength={500} onChange={(e) => set("sourceUrl", e.target.value)} /></FormField>
          </div>
        )}
        {isPeople && (
          <fieldset className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <legend className="text-console-meta text-muted-2 mb-1">Call ({env.clock.timezone ?? "event time"})</legend>
            <FormField label="Call time"><Input type="datetime-local" value={draft.callTime} onChange={(e) => set("callTime", e.target.value)} /></FormField>
            <FormField label="Release time"><Input type="datetime-local" value={draft.releaseTime} onChange={(e) => set("releaseTime", e.target.value)} /></FormField>
            <FormField label="Where to report" className="sm:col-span-2"><Input value={draft.callLocation} maxLength={160} onChange={(e) => set("callLocation", e.target.value)} placeholder="Stage door" /></FormField>
          </fieldset>
        )}
        {error && <p role="alert" className="text-console-meta text-status-red">{error}</p>}
        <div className="flex justify-end gap-2">
          <Button type="button" variant="ghost" onClick={requestClose}>Cancel</Button>
          <Button type="submit" variant="primary" disabled={env.busy || !valid}>Save</Button>
        </div>
      </form>
      )}
    </FormModal>
  );
}

export const newAssignDraft = (requirementId: string): AssignDraft => ({ id: newId(), expectedVersion: null, requirementId, label: "", mode: "manual", personId: "", callTime: "", callLocation: "", releaseTime: "", sourceSystem: "", sourceUrl: "" });
export const assignDraftFrom = (a: Assignment, clock: Env["clock"]): AssignDraft => ({ id: a.id, expectedVersion: a.version, requirementId: a.requirementId, label: a.label, mode: a.mode, personId: a.personId ?? "", callTime: isoToWall(a.callTime, clock.timezone), callLocation: a.callLocation ?? "", releaseTime: isoToWall(a.releaseTime, clock.timezone), sourceSystem: a.source.system ?? "", sourceUrl: a.source.url ?? "" });

// ---- The requirements list -------------------------------------------------------------------------------------------------------------
export function RequirementsPanel({ env, initialKind }: { env: Env; initialKind?: RequirementKind | "all" }) {
  const [kind, setKind] = useState<RequirementKind | "all">(initialKind ?? "all");
  const form = useFormDraft<RequirementDraft>();
  const assign = useFormDraft<AssignDraft>();
  const flow = useAssertFlow(env);
  const notify = useNotify();
  const shows = env.sessions.map((s) => ({ id: s.id, label: `${s.dayLabel} ${s.sessionLabel}`.trim() }));
  const sections = env.sessions.flatMap((s) => s.partitions.map((x) => ({ id: x.id, label: `${s.sessionLabel}: ${x.label}` })));
  const cues = env.sessions.flatMap((s) => s.items.map((p) => ({ id: p.id, label: `${s.sessionLabel}: ${p.order}. ${p.title}` })));

  const groups = useMemo(() => {
    const rows = env.view.active.filter((r) => kind === "all" || r.kind === kind);
    const out: { key: string; label: string; items: Requirement[] }[] = [];
    const ev = rows.filter((r) => r.scope.level === "event");
    if (ev.length) out.push({ key: "event", label: "Whole event", items: ev });
    for (const s of env.sessions) {
      const showRows = rows.filter((r) => r.scope.level === "show" && r.scope.id === s.id);
      if (showRows.length) out.push({ key: `show-${s.id}`, label: `${s.dayLabel} ${s.sessionLabel}: whole show`.trim(), items: showRows });
      for (const part of s.partitions) {
        const sr = rows.filter((r) => r.scope.level === "section" && r.scope.id === part.id);
        if (sr.length) out.push({ key: `section-${part.id}`, label: `${s.sessionLabel}: section "${part.label}" (${env.view.sections[part.id]?.activeCueIds.length ?? 0} cues)`, items: sr });
      }
      for (const p of s.items) {
        const cr = rows.filter((r) => r.scope.level === "cue" && r.scope.id === p.id);
        if (cr.length) out.push({ key: `cue-${p.id}`, label: `${s.sessionLabel}: ${p.order}. ${p.title}`, items: cr });
      }
    }
    return out;
  }, [env.view.active, env.view.sections, env.sessions, kind]);

  async function remove(r: Requirement) {
    const res = await env.run({ op: "requirement.remove", id: r.id, expectedVersion: r.version });
    notify(res, `Removed "${r.title}". The history stays.`);
  }
  async function removeAssignment(a: Assignment) {
    const res = await env.run({ op: "assignment.remove", id: a.id, expectedVersion: a.version });
    notify(res, `Removed ${a.label}.`);
  }

  return (
    <div className="flex flex-col gap-4">
      <div className="flex items-end gap-3 flex-wrap justify-between">
        <FormField label="Kind" className="w-48">
          <NativeSelect value={kind} onChange={(v) => setKind(v as RequirementKind | "all")} aria-label="Filter by kind">
            <option value="all">All kinds</option>
            {(Object.keys(KIND_LABEL) as RequirementKind[]).map((k) => (<option key={k} value={k}>{KIND_LABEL[k]}</option>))}
          </NativeSelect>
        </FormField>
        {env.snap.can.manage && (
          <Button variant="primary" onClick={() => form.start(emptyDraft(newId(), kind === "all" ? "resource" : kind))}><Plus className="h-4 w-4" strokeWidth={2} /> Add a requirement</Button>
        )}
      </div>

      {groups.length === 0 ? (
        <EmptyState title={kind === "all" ? "No requirements yet" : `No ${KIND_LABEL[kind].toLowerCase()} requirements`} body="A requirement says what the show needs and who is accountable. It says nothing about whether it is ready until someone confirms it." />
      ) : (
        groups.map((g) => (
          <section key={g.key} aria-label={g.label} className="flex flex-col gap-2">
            <h3 className="text-console-label uppercase tracking-wide text-muted-2">{g.label}</h3>
            <ul className="flex flex-col gap-2">
              {g.items.map((r) => {
                const e = env.view.evals.get(r.id)!;
                const perm = env.snap.perms[r.id];
                const asg = activeAssignments(env.snap.assignments.filter((a) => a.requirementId === r.id));
                const canStep = !!perm && (perm.assert || r.ownerUserId === env.snap.userId);
                return (
                  <li key={r.id} className="rounded-panel border border-line-soft bg-card/50 px-4 py-3 flex flex-col gap-1.5" data-requirement={r.id}>
                    <div className="flex items-center gap-2 flex-wrap">
                      <StateChip state={e.state} />
                      <span className="text-console-sm font-medium text-primary">{r.title}{r.quantity > 1 ? ` ×${r.quantity}` : ""}</span>
                      <Badge tone="muted">{KIND_LABEL[r.kind]}</Badge>
                      {r.criticality === "critical" && <Badge tone="red">Critical</Badge>}
                      {r.criticality === "optional" && <Badge tone="muted">Optional</Badge>}
                    </div>
                    <p className="text-console-meta text-muted">{e.reasons.join(" · ")}</p>
                    <p className="text-console-meta text-muted-2">
                      Owner: {r.ownerName ?? "nobody named"}{r.department ? ` · ${r.department}` : ""}{r.location ? ` · ${r.location}` : ""}
                      {r.windowStart ? ` · needed ${whenLabel(r.windowStart, env.clock)}${r.windowEnd ? ` to ${whenLabel(r.windowEnd, env.clock)}` : ""}` : ""}
                    </p>
                    <ProvenanceLine e={e} />
                    <ConfirmedLine e={e} nowMs={env.nowMs} />
                    {e.stageReached && <p className="text-console-meta text-muted-2">Furthest step confirmed: {STAGE_LABEL[e.stageReached] ?? e.stageReached}</p>}
                    {asg.length > 0 && (
                      <ul className="flex flex-col gap-0.5 mt-1">
                        {asg.map((a) => (
                          <li key={a.id} className="flex items-center gap-2 text-console-meta text-muted flex-wrap">
                            <span className="text-primary">{a.label}</span>
                            <Badge tone="muted">{a.mode === "manual" ? "by hand" : a.mode === "external" ? a.source.system ?? "external" : "crew list"}</Badge>
                            {(r.kind === "role" || r.kind === "person") && <span>{CALL_LABEL[callState(a)]}</span>}
                            {env.snap.can.manage && perm?.manage && (
                              <>
                                <button type="button" className="underline underline-offset-2 hover:text-primary cursor-pointer" onClick={() => assign.start(assignDraftFrom(a, env.clock))}>Edit</button>
                                <button type="button" className="underline underline-offset-2 hover:text-primary cursor-pointer" onClick={() => void removeAssignment(a)}>Remove</button>
                              </>
                            )}
                          </li>
                        ))}
                      </ul>
                    )}
                    <div className="flex gap-2 flex-wrap mt-1">
                      {canStep && <Button size="sm" variant="secondary" onClick={() => flow.start(r.id)}>Confirm or flag…</Button>}
                      {perm?.manage && r.kind !== "media" && r.kind !== "space" && r.kind !== "document" && <Button size="sm" variant="ghost" onClick={() => assign.start(newAssignDraft(r.id))}>Assign…</Button>}
                      {perm?.manage && <Button size="sm" variant="ghost" onClick={() => form.start(draftFrom(r, env.clock))}>Edit</Button>}
                      {perm?.manage && <Button size="sm" variant="ghost" onClick={() => void remove(r)}>Remove</Button>}
                    </div>
                  </li>
                );
              })}
            </ul>
          </section>
        ))
      )}

      {env.view.orphaned.length > 0 && (
        <section aria-label="Attached to something that no longer exists" className="flex flex-col gap-2">
          <h3 className="text-console-label uppercase tracking-wide text-status-orange">Attached to a cue, section or show that no longer exists ({env.view.orphaned.length})</h3>
          <ul className="flex flex-col gap-1">
            {env.view.orphaned.map((r) => (
              <li key={r.id} className="flex items-center gap-2 text-console-sm text-muted flex-wrap">
                <span>{r.title}</span>
                {env.snap.perms[r.id]?.manage && (
                  <>
                    <Button size="sm" variant="ghost" onClick={() => form.start({ ...draftFrom(r, env.clock), level: "event", scopeId: "" })}>Move to the whole event…</Button>
                    <Button size="sm" variant="ghost" onClick={() => void remove(r)}>Remove</Button>
                  </>
                )}
              </li>
            ))}
          </ul>
        </section>
      )}
      {env.view.inactive.length > 0 && (
        <div className="flex flex-col gap-1" data-not-counting>
          <p className="text-console-meta text-muted-2">{env.view.inactive.length} requirement{env.view.inactive.length === 1 ? " is" : "s are"} on cut cues, on an empty section or one whose cues are all cut, or on a cancelled or archived show, and do not block.</p>
          <ul className="text-console-meta text-muted-2 list-disc pl-5">
            {env.view.inactive.map((r) => (<li key={r.id}>{r.title}{env.view.notCountingWhy[r.id] ? `: ${env.view.notCountingWhy[r.id]}` : ""}</li>))}
          </ul>
        </div>
      )}

      <RequirementDialog
        form={form}
        shows={shows}
        sections={sections}
        cues={cues}
        media={env.snap.media}
        busy={env.busy}
        clock={env.clock}
        userId={env.snap.userId} canNameOwner={env.snap.can.nameOwner}
        onSave={async (d) => {
          const r = await env.run(commandFrom(d, env.clock));
          if (r.ok) { notify(r, "Saved."); return { ok: true }; }
          return { ok: false, error: r.error, unknown: uncertainCode(r) };
        }}
      />
      <AssignDialog env={env} req={assign.draft ? env.snap.requirements.find((r) => r.id === assign.draft!.requirementId) ?? null : null} form={assign} />
      {flow.element}
    </div>
  );
}
