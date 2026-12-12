"use client";

import { useEffect, useState } from "react";
import { Plus, Printer } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button, LinkButton } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { FormField } from "@/components/ui/form-field";
import { Input } from "@/components/ui/input";
import { CALL_LABEL, callState, crewSlots, responseNeeded, type Assignment } from "@/lib/domain/requirements";
import { newId } from "@/lib/use-readiness";
import { FormModal, useFormDraft, uncertainCode } from "@/components/readiness/use-form-draft";
import { useNotify, type Env } from "@/components/readiness/env";
import { NativeSelect, RequirementDialog, commandFrom, emptyDraft, whenLabel, type RequirementDraft } from "@/components/readiness/parts";
import { AssignDialog, assignDraftFrom, type AssignDraft } from "@/components/readiness/requirements-panel";

// Crew (KF-174..177): role slots with headcount, separate from the people filling them; calls with four separate steps.
type Contact = { phone: string | null; email: string | null };
interface Member { user_id: string | null; invited_email: string | null; role: string; status: string }
interface PersonDraft { id: string; expectedVersion: number | null; name: string; department: string; userId: string; phone: string; email: string; setContact: boolean }

export function CrewPanel({ env }: { env: Env }) {
  const notify = useNotify();
  const { snap } = env;
  const slots = crewSlots(env.view.active, snap.assignments);
  const form = useFormDraft<RequirementDraft>();
  const assign = useFormDraft<AssignDraft>();
  const personForm = useFormDraft<PersonDraft>();
  const person = personForm.draft;
  const [contacts, setContacts] = useState<Record<string, Contact> | null>(null);
  const [members, setMembers] = useState<Member[]>([]);

  useEffect(() => {
    if (!snap.can.contacts) return;
    let live = true;
    fetch(`/api/events/${encodeURIComponent(env.eventId)}/readiness/contacts`, { cache: "no-store" })
      .then((r) => r.json())
      .then((d) => live && d?.ok && setContacts(d.contacts ?? {}))
      .catch(() => {});
    return () => { live = false; };
  }, [env.eventId, snap.can.contacts, snap.people.length]);
  useEffect(() => {
    if (!snap.can.manage) return;
    let live = true;
    fetch(`/api/events/${encodeURIComponent(env.eventId)}/collaborators`)
      .then((r) => r.json())
      .then((d) => live && setMembers((d?.collaborators ?? []).filter((c: Member) => c.status === "accepted" && c.user_id)))
      .catch(() => {});
    return () => { live = false; };
  }, [env.eventId, snap.can.manage]);

  const unfilledTotal = slots.reduce((n, s) => n + s.unfilled, 0);
  const people = snap.people.filter((p) => !p.removedAt);
  const reqById = new Map(snap.requirements.map((r) => [r.id, r]));
  const callable = snap.assignments.filter((a) => !a.removedAt && reqById.get(a.requirementId) && !reqById.get(a.requirementId)!.removedAt && ["role", "person"].includes(reqById.get(a.requirementId)!.kind));
  const toIssue = callable.filter((a) => a.callTime && a.callLocation && (["accepted", "needs-reissue"] as string[]).includes(callState(a)));

  async function act(cmd: Record<string, unknown>, ok: string) {
    const r = await env.run(cmd);
    notify(r, ok);
  }

  return (
    <div className="flex flex-col gap-6">
      <section aria-label="Role slots" className="flex flex-col gap-3">
        <div className="flex items-center justify-between gap-3 flex-wrap">
          <div>
            <h3 className="text-console-md text-primary">Roles and headcount</h3>
            <p className="text-console-meta text-muted-2" data-unfilled={unfilledTotal}>
              {slots.length === 0 ? "No crew roles recorded." : unfilledTotal === 0 ? "Every recorded role slot is filled. That only covers the roles that were recorded." : `${unfilledTotal} place${unfilledTotal === 1 ? "" : "s"} still unfilled.`}
            </p>
          </div>
          <div className="flex items-center gap-2 flex-wrap">
            <LinkButton href={`/e/${env.eventId}/readiness/call-sheet`} variant="secondary" data-print-call-sheet><Printer className="h-4 w-4" strokeWidth={2} /> Print call sheet</LinkButton>
            {snap.can.manage && <Button variant="primary" onClick={() => form.start(emptyDraft(newId(), "role", "event"))}><Plus className="h-4 w-4" strokeWidth={2} /> Add a role</Button>}
          </div>
        </div>
        {slots.length === 0 ? (
          <EmptyState title="No crew roles yet" body="Record the roles the event needs and how many people each takes. A list of names is not a staffing plan." />
        ) : (
          <div className="overflow-x-auto rounded-panel border border-line-soft">
            <table className="w-full text-console-sm">
              <thead className="text-console-label uppercase tracking-wide text-muted-2">
                <tr><th className="text-left px-3 py-2">Department</th><th className="text-left px-3 py-2">Role</th><th className="text-right px-3 py-2">Needed</th><th className="text-right px-3 py-2">Filled</th><th className="text-right px-3 py-2">Open</th><th className="text-left px-3 py-2">Lead</th><th className="text-left px-3 py-2">Who</th></tr>
              </thead>
              <tbody>
                {slots.map((s) => (
                  <tr key={s.requirementId} className="border-t border-line-soft align-top" data-slot={s.requirementId}>
                    <td className="px-3 py-2 text-muted">{s.department}</td>
                    <td className="px-3 py-2 text-primary">{s.role}</td>
                    <td className="px-3 py-2 text-right tnum">{s.required}</td>
                    <td className="px-3 py-2 text-right tnum">{s.filled}</td>
                    <td className={`px-3 py-2 text-right tnum ${s.unfilled > 0 ? "text-status-red font-medium" : "text-muted-2"}`}>{s.unfilled}</td>
                    <td className="px-3 py-2 text-muted">{s.leadName ?? "none named"}</td>
                    <td className="px-3 py-2 text-muted">{s.names.join(", ") || "nobody"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <section aria-label="Calls" className="flex flex-col gap-3">
        <div className="flex items-center justify-between gap-3 flex-wrap">
          <h3 className="text-console-md text-primary">Calls</h3>
          {snap.can.manage && toIssue.length > 0 && (
            <Button variant="secondary" onClick={() => void act({ op: "call.issue", assignmentIds: toIssue.map((a) => a.id) }, `Issued ${toIssue.length} call${toIssue.length === 1 ? "" : "s"}.`)}>
              Issue {toIssue.length} final call{toIssue.length === 1 ? "" : "s"}
            </Button>
          )}
        </div>
        <p className="text-console-meta text-muted-2">An invitation, an acceptance, a final call and its acknowledgement are four separate steps. An email is not a commitment.</p>
        {callable.length === 0 ? (
          <p className="text-console-sm text-muted-2">Nobody is assigned to a role yet. Assign people from Requirements, or add a role above.</p>
        ) : (
          <ul className="flex flex-col gap-2">
            {callable.map((a) => <CallRow key={a.id} a={a} env={env} reqTitle={reqById.get(a.requirementId)!.title} onEdit={() => assign.start(assignDraftFrom(a, env.clock))} act={act} />)}
          </ul>
        )}
      </section>

      <section aria-label="People" className="flex flex-col gap-3">
        <div className="flex items-center justify-between gap-3 flex-wrap">
          <h3 className="text-console-md text-primary">People</h3>
          {snap.can.manage && <Button variant="secondary" onClick={() => personForm.start({ id: newId(), expectedVersion: null, name: "", department: "", userId: "", phone: "", email: "", setContact: false })}><Plus className="h-4 w-4" strokeWidth={2} /> Add a person</Button>}
        </div>
        {people.length === 0 ? <p className="text-console-sm text-muted-2">No people recorded.</p> : (
          <ul className="grid grid-cols-1 md:grid-cols-2 gap-2">
            {people.map((p) => (
              <li key={p.id} className="rounded-panel border border-line-soft px-4 py-2.5 flex flex-col gap-0.5">
                <span className="text-console-sm text-primary">{p.name}{p.department ? <span className="text-muted-2"> · {p.department}</span> : null}</span>
                <span className="text-console-meta text-muted-2">{p.userId ? "Has an account on this event (sees their own calls)" : "No account linked (no personal page)"}</span>
                {snap.can.contacts && (contacts?.[p.id]?.phone || contacts?.[p.id]?.email) && (
                  <span className="text-console-meta text-muted" data-contact>{[contacts[p.id].phone, contacts[p.id].email].filter(Boolean).join(" · ")} <Badge tone="muted">restricted</Badge></span>
                )}
                {snap.can.manage && (
                  <button type="button" className="self-start text-console-meta underline underline-offset-2 text-muted hover:text-primary cursor-pointer" onClick={() => { personForm.start({ id: p.id, expectedVersion: p.version, name: p.name, department: p.department ?? "", userId: p.userId ?? "", phone: contacts?.[p.id]?.phone ?? "", email: contacts?.[p.id]?.email ?? "", setContact: false }); }}>
                    Edit {p.name}
                  </button>
                )}
              </li>
            ))}
          </ul>
        )}
        {!snap.can.contacts && <p className="text-console-meta text-muted-2">Phone numbers and email addresses are visible only to people who may read contacts.</p>}
      </section>

      <RequirementDialog
        form={form}
        shows={env.sessions.map((s) => ({ id: s.id, label: `${s.dayLabel} ${s.sessionLabel}`.trim() }))} sections={env.sessions.flatMap((s) => s.partitions.map((x) => ({ id: x.id, label: `${s.sessionLabel}: ${x.label}` })))} cues={env.sessions.flatMap((s) => s.items.map((p) => ({ id: p.id, label: `${s.sessionLabel}: ${p.order}. ${p.title}` })))}
        media={[]} busy={env.busy} clock={env.clock} userId={snap.userId} canNameOwner={snap.can.nameOwner}
        onSave={async (d) => { const r = await env.run(commandFrom(d, env.clock)); if (r.ok) { notify(r, "Role saved."); return { ok: true }; } return { ok: false, error: r.error, unknown: uncertainCode(r) }; }}
      />
      <AssignDialog env={env} req={assign.draft ? snap.requirements.find((r) => r.id === assign.draft!.requirementId) ?? null : null} form={assign} />
      {person && (
        <FormModal form={personForm} title={person.expectedVersion === null ? "Add a person" : "Edit person"} size="md">
          {(requestClose) => (
          <form
            className="flex flex-col gap-4"
            onSubmit={(e) => {
              e.preventDefault();
              void personForm.submit(async (d) => {
                const r = await env.run({ op: "person.save", id: d.id, expectedVersion: d.expectedVersion, name: d.name, department: d.department || null, userId: d.userId || null, phone: d.phone || null, email: d.email || null, setContact: d.setContact });
                if (r.ok) { notify(r, "Saved."); return { ok: true }; }
                return { ok: false, error: r.error, unknown: uncertainCode(r) };
              });
            }}
          >
            <FormField label="Name"><Input value={person.name} maxLength={120} onChange={(e) => personForm.set({ ...person, name: e.target.value })} /></FormField>
            <FormField label="Department"><Input value={person.department} maxLength={80} onChange={(e) => personForm.set({ ...person, department: e.target.value })} /></FormField>
            <FormField label="Account on this event (so they can see their own calls)">
              <NativeSelect value={person.userId} onChange={(v) => personForm.set({ ...person, userId: v })} aria-label="Account on this event" disabled={!snap.can.linkAccounts}>
                <option value="">No account linked</option>
                {members.map((m) => (<option key={m.user_id as string} value={m.user_id as string}>{m.invited_email ?? m.user_id} ({m.role})</option>))}
                {snap.userId && !members.some((m) => m.user_id === snap.userId) && <option value={snap.userId}>Me</option>}
              </NativeSelect>
            </FormField>
            {!snap.can.linkAccounts && <p className="text-console-meta text-muted-2 -mt-2">Only the event owner can link a person to an account.</p>}
            {snap.can.manageContacts && (
              <fieldset className="flex flex-col gap-3 rounded-control border border-line-soft px-3 py-3">
                <legend className="text-console-meta text-muted-2 px-1">Contact details (restricted)</legend>
                <FormField label="Phone"><Input type="tel" value={person.phone} maxLength={40} onChange={(e) => personForm.set({ ...person, phone: e.target.value, setContact: true })} /></FormField>
                <FormField label="Email"><Input type="email" value={person.email} maxLength={200} onChange={(e) => personForm.set({ ...person, email: e.target.value, setContact: true })} /></FormField>
              </fieldset>
            )}
            {personForm.error && <p role="alert" className="text-console-meta text-status-red">{personForm.error}</p>}
            <div className="flex justify-end gap-2"><Button type="button" variant="ghost" onClick={requestClose}>Cancel</Button><Button type="submit" variant="primary" disabled={env.busy || !person.name.trim()}>Save</Button></div>
          </form>
          )}
        </FormModal>
      )}
    </div>
  );
}

function CallRow({ a, env, reqTitle, onEdit, act }: { a: Assignment; env: Env; reqTitle: string; onEdit: () => void; act: (cmd: Record<string, unknown>, ok: string) => Promise<void> }) {
  const st = callState(a);
  const needed = responseNeeded(a);
  const manage = env.snap.can.manage;
  const mine = a.personId !== null && env.snap.myPersonIds.includes(a.personId);
  return (
    <li className="rounded-panel border border-line-soft bg-card/50 px-4 py-3 flex flex-col gap-1" data-call={a.id} data-call-state={st}>
      <div className="flex items-center gap-2 flex-wrap">
        <span className="text-console-sm font-medium text-primary">{a.label}</span>
        <span className="text-console-meta text-muted-2">{reqTitle}</span>
        <Badge tone={st === "acknowledged" ? "green" : st === "declined" ? "red" : st === "draft" ? "muted" : "orange"}>{CALL_LABEL[st]}</Badge>
      </div>
      <p className="text-console-meta text-muted">
        Call {whenLabel(a.callTime, env.clock)} · {a.callLocation ?? "place not set"} · release {whenLabel(a.releaseTime, env.clock)}
        {a.issuedVersion !== null ? ` · latest issue: call ${a.issuedVersion}${a.issuedAt ? `, ${whenLabel(a.issuedAt, env.clock)}` : ""}` : " · no final call issued"}
      </p>
      {needed && <p className="text-console-meta text-accent">Still needed: {needed}</p>}
      <div className="flex gap-2 flex-wrap mt-1">
        {manage && st === "draft" && <Button size="sm" variant="secondary" onClick={() => void act({ op: "call.invite", assignmentId: a.id }, "Invited.")}>Invite</Button>}
        {manage && (st === "accepted" || st === "needs-reissue") && <Button size="sm" variant="secondary" onClick={() => void act({ op: "call.issue", assignmentIds: [a.id] }, "Call issued.")}>Issue the final call</Button>}
        {manage && <Button size="sm" variant="ghost" onClick={onEdit}>Edit call</Button>}
        {mine && st === "invited" && (
          <>
            <Button size="sm" variant="primary" onClick={() => void act({ op: "call.respond", assignmentId: a.id, response: "accepted", callVersion: a.callVersion }, "Accepted.")}>Accept</Button>
            <Button size="sm" variant="ghost" onClick={() => void act({ op: "call.respond", assignmentId: a.id, response: "declined", callVersion: a.callVersion }, "Declined.")}>Decline</Button>
          </>
        )}
        {mine && (st === "issued" || st === "reack-needed") && a.issuedVersion !== null && (
          <Button size="sm" variant="primary" onClick={() => void act({ op: "call.acknowledge", assignmentId: a.id, callVersion: a.issuedVersion as number }, "Acknowledged.")}>I acknowledge this call</Button>
        )}
      </div>
    </li>
  );
}
