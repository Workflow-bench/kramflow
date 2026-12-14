"use client";

import { useEffect, useId } from "react";
import { Copy, RefreshCw, UserPlus } from "lucide-react";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { Select } from "@/components/ui/select";
import { Badge } from "@/components/ui/badge";
import { FormField } from "@/components/ui/form-field";
import { EmptyState } from "@/components/ui/empty-state";
import { ErrorState } from "@/components/ui/error-state";
import { LoadingState } from "@/components/ui/loading-state";
import { Checkbox } from "@/components/ui/checkbox";
import { Disclosure } from "@/components/ui/disclosure";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { SectionHeader, GroupHeading } from "@/components/ui/section-header";
import { useIsOwner } from "@/lib/event-context";
import { AttemptsFor, MutationScope } from "@/components/cue-sheet/mutation-context";
import { COLLAB_ATTEMPT_PREFIX, draftOnly, type CollaboratorsApi } from "@/components/forms/use-collaborators";
import { ROLE_LABEL, ROLE_SUMMARY, GRANT_PRESETS, MEMBER_ROLES, expiryText, grantAbilitiesText, grantAbilityList, grantPresetLabel, inviteState, scopeName, words, type Member, type MemberRole, type ScopeGrant } from "@/lib/domain/collaborators";
import type { RolePreset, ScopeKind } from "@/lib/domain/capabilities";

const NOT_ENABLED = "Changing who has access isn't enabled on this database yet, so this list is read-only. Nothing here can be changed until the database is updated.";
const MANAGER_NOTE = "Only the event owner can invite people, change roles or remove them.";
const other = (r: MemberRole): MemberRole => (r === "editor" ? "viewer" : "editor");

/** Settings -> Collaborators: who owns this event, who has joined, who is invited, and the owner's tools to invite, change a role, resend, revoke, remove and grant scoped access. The state lives in the Settings page's workspace. */
export function CollaboratorsSection({ c }: { c: CollaboratorsApi }) {
  const { activate } = c;
  useEffect(() => { activate(); }, [activate]);
  const ids = useId();
  const r = c.roster;
  const isOwner = useIsOwner();
  const roster = r.value;
  const d = c.dialog;
  const targets = c.scopes.value?.targets ?? null;
  const grantsOf = (m: Member): ScopeGrant[] => (m.userId ? c.scopes.value?.grants.filter((g) => g.userId === m.userId) ?? [] : []);

  return (
    <div className="flex flex-col gap-6" data-collaborators data-load={r.load}>
      <SectionHeader title="Collaborators" description="Who can work on this event. The owner is always in charge; editors and viewers are added by invitation, and their access can be adjusted here." />

      {r.load === "loading" && <div data-read-loading><LoadingState title="Loading the people in this event…" className="items-start px-0 py-3 text-left" /></div>}

      {r.load === "failed" && (
        <div data-read-failed>
          <ErrorState title="Couldn’t load collaborators" body={`${r.failure?.message ?? "The list could not be read."} This is not the same as having none.`} onRetry={c.refresh} retryLabel="Try again" />
        </div>
      )}

      {roster && (
        <>
          {r.stale && (
            <div role="status" className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-panel border border-status-orange/30 bg-card px-fit-4 py-3 text-console-sm text-status-orange" data-stale>
              <span className="min-w-0 [overflow-wrap:anywhere]">This list may be out of date: the latest read failed ({r.failure?.message ?? "no answer"}). What you see is from an earlier read.</span>
              <Button size="sm" variant="secondary" onClick={c.refresh} disabled={r.busy}>Try again</Button>
            </div>
          )}
          {!roster.safe && c.canManage && <p role="status" className="text-console-meta text-status-orange" data-not-enabled>{NOT_ENABLED}</p>}
          {!c.canManage && <div className="flex flex-wrap items-center gap-x-3 gap-y-1" data-read-only><Badge>Read only</Badge><p className="min-w-0 text-console-meta text-muted-2">{MANAGER_NOTE} You can see who has access to this event.</p></div>}

          <section aria-labelledby={`${ids}-owner`} className="flex flex-col gap-2" data-owner>
            <GroupHeading id={`${ids}-owner`}>Event owner</GroupHeading>
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-console-sm">
              <span className="min-w-0 [overflow-wrap:anywhere] text-primary">{roster.owner.email ?? "Owner (address not available)"}</span>
              <Badge tone="accent">Owner</Badge>
              {roster.owner.you && <Badge tone="muted">You</Badge>}
            </div>
            <p className="text-console-meta text-muted-2 max-w-prose">The owner has every ability and is not part of the member list. The owner can&rsquo;t be removed or given a lower role here; ownership moves through its own transfer step.</p>
          </section>

          <section aria-labelledby={`${ids}-members`} className="flex flex-col gap-2" data-members>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <GroupHeading id={`${ids}-members`}>Members ({roster.members.length})</GroupHeading>
              <Button size="sm" variant="ghost" onClick={c.refresh} disabled={r.busy} aria-label="Refresh the list of people"><RefreshCw className="h-3 w-3" strokeWidth={2} />Refresh</Button>
            </div>
            {roster.members.length === 0 ? (
              <EmptyState title="No members yet" body={c.canManage ? "Invite someone below to give them access to this event." : "Only the event owner has access right now."} />
            ) : (
              <ul className="flex flex-col">
                {roster.members.map((m) => {
                  const busy = c.rowBusy(m);
                  const gs = grantsOf(m);
                  const draft = m.userId ? c.grants[m.userId] : undefined;
                  return (
                    <li key={m.id} className="border-b border-line-soft py-3 flex flex-col gap-2" data-member={m.id}>
                      <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2">
                        <div className="min-w-0 flex flex-col gap-1.5">
                          <span className="text-console-sm text-primary [overflow-wrap:anywhere]" data-identity>{m.email}</span>
                          <span className="flex flex-wrap items-center gap-2">
                            <Badge tone="muted">{ROLE_LABEL[m.role]}</Badge>
                            <Badge tone="green" dot>Accepted</Badge>
                            {gs.length > 0 && <Badge tone="blue">{gs.length} scoped grant{gs.length === 1 ? "" : "s"}</Badge>}
                          </span>
                        </div>
                        {c.canManage && (
                          <div className="flex flex-wrap gap-2">
                            <Button size="sm" variant="secondary" onClick={() => c.askRole(m.id, other(m.role))} disabled={!c.canChange || busy || !!d} aria-label={`Change role of ${m.email} to ${ROLE_LABEL[other(m.role)]}`}>Change role</Button>
                            <Button size="sm" variant="danger-minor" onClick={() => c.askRemove(m.id)} disabled={!c.canChange || busy || !!d} aria-label={`Remove member ${m.email}`}>Remove member</Button>
                          </div>
                        )}
                      </div>
                      {c.canManage && m.userId && (
                        <Disclosure
                          data-scopes={m.userId}
                          open={draft?.open || undefined}
                          onToggle={(e) => { const o = (e.currentTarget as HTMLDetailsElement).open; if (o !== !!draft?.open) c.openGrant(m.userId!, o); }}
                          title={`Scoped access (advanced) · ${gs.length}`}
                          description="Add abilities for one show or department on top of the base role."
                          bodyClassName="px-3 py-3"
                        >
                          <ScopedAccess c={c} m={m} grants={gs} targets={targets} />
                        </Disclosure>
                      )}
                    </li>
                  );
                })}
              </ul>
            )}
          </section>

          {c.canManage && (
            <section aria-labelledby={`${ids}-pending`} className="flex flex-col gap-2" data-invites>
              <GroupHeading id={`${ids}-pending`}>Invitations ({roster.invites.length})</GroupHeading>
              {roster.invites.length === 0 ? (
                <p className="text-console-meta text-muted-2">No invitations are waiting. A person appears under Members once they accept.</p>
              ) : (
                <ul className="flex flex-col">
                  {roster.invites.map((m) => {
                    const state = inviteState(m, roster.serverTime);
                    const busy = c.rowBusy(m);
                    return (
                      <li key={m.id} className="border-b border-line-soft py-3 flex flex-col gap-2" data-invite={m.id} data-invite-state={state}>
                        <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2">
                          <div className="min-w-0 flex flex-col gap-1.5">
                            <span className="text-console-sm text-primary [overflow-wrap:anywhere]" data-identity>{m.email}</span>
                            <span className="flex flex-wrap items-center gap-2">
                              <Badge tone="muted">Invited as {ROLE_LABEL[m.role]}</Badge>
                              <Badge tone={state === "expired" ? "red" : "orange"} dot>{state === "expired" ? "Expired" : "Pending"}</Badge>
                              {m.expiresAt && <span className="text-console-meta text-muted-2" data-expiry>{state === "expired" ? "Expired" : "Expires"} {expiryText(m.expiresAt)}</span>}
                            </span>
                            <span className="text-console-meta text-muted-2">{state === "expired" ? "The link no longer works. Resend issues a replacement." : "They can do nothing yet. Access starts only when they accept."}</span>
                          </div>
                        </div>
                        <div className="flex flex-wrap gap-2">
                          {m.token && state === "pending" && <Button size="sm" variant="ghost" onClick={() => void c.copyLink(m.id)} aria-label={`Copy invite link for ${m.email}`}><Copy className="h-3 w-3" strokeWidth={2} />Copy invite link</Button>}
                          <Button size="sm" variant="secondary" onClick={() => c.askResend(m.id)} disabled={!c.canChange || busy || !!d} aria-label={`Resend invitation to ${m.email}`}>Resend</Button>
                          <Button size="sm" variant="danger-minor" onClick={() => c.askRemove(m.id)} disabled={!c.canChange || busy || !!d} aria-label={`Revoke invitation to ${m.email}`}>Revoke invite</Button>
                        </div>
                        {c.manual?.id === m.id && (
                          <div className="flex flex-col gap-1" data-manual-copy>
                            <label htmlFor={`${ids}-manual`} className="text-console-meta text-muted-2">Invitation link (select and copy)</label>
                            <Input id={`${ids}-manual`} readOnly value={c.manual.link} onFocus={(e) => e.currentTarget.select()} />
                          </div>
                        )}
                      </li>
                    );
                  })}
                </ul>
              )}
              {c.copyFailed && <p role="alert" className="text-console-sm text-status-orange" data-copy-failed>{c.copyFailed} <Button size="sm" variant="ghost" onClick={c.dismissManual}>Dismiss</Button></p>}
            </section>
          )}

          {c.notice && <p role="alert" className="text-console-sm text-status-orange [overflow-wrap:anywhere]" data-collab-notice>{c.notice} <Button size="sm" variant="ghost" onClick={c.dismissNotice}>Dismiss</Button></p>}
        </>
      )}

      {/* Shown for the event's owner as soon as the page knows it, even while the list is loading or failed to load (the fields are then off and say why); the list, once read, is the authority. */}
      {(roster ? c.canManage : isOwner) && (
          <form onSubmit={(e) => { e.preventDefault(); void c.invite(); }} className="flex flex-col gap-2" aria-busy={c.inviting} data-invite-form>
            <GroupHeading>Invite collaborator</GroupHeading>
            {/* The action lines up with the fields by sharing their label row (an invisible copy of the label text, so it scales with the text size); it stacks under them on a phone. */}
            <div className="flex flex-wrap items-start gap-2">
              <FormField label="Add by email" className="min-w-0 flex-1 basis-56" error={c.emailError ?? undefined}>
                <Input type="email" value={c.email} onChange={(e) => c.setEmail(e.target.value)} placeholder="name@example.com" disabled={!c.canChange} />
              </FormField>
              <FormField label="Role" className="min-w-0 max-w-full basis-36">
                <Select value={c.role} onChange={(v) => c.setRole(v as MemberRole)} options={MEMBER_ROLES.map((x) => ({ value: x, label: ROLE_LABEL[x] }))} disabled={!c.canChange} />
              </FormField>
              <div className="flex flex-col gap-1.5"><span aria-hidden="true" className="invisible text-console-meta">Action</span><Button type="submit" variant="primary" size="md" loading={c.inviting} disabled={!c.canInvite}><UserPlus className="h-3.5 w-3.5" strokeWidth={2} />Invite collaborator</Button></div>
            </div>
            {!roster && <p className="text-console-meta text-muted-2" data-invite-wait>{r.load === "failed" ? "Inviting is off until the list of people can be read." : "Inviting is available once the list of people has loaded."}</p>}
            <p className="text-console-meta text-muted-2 max-w-prose" data-role-explainer><strong className="font-medium text-muted">{ROLE_LABEL[c.role]}:</strong> {ROLE_SUMMARY[c.role]}</p>
            <p className="text-console-meta text-muted-2 max-w-prose">Sending stores an invitation; it does not give access. Access starts when the person accepts. If they have no account yet we also email a temporary password. Inviting an address that already has an invitation replaces it, and the earlier link stops working.</p>
            {c.inviteNote && <p role="status" className={c.inviteNote.tone === "ok" ? "text-console-sm text-status-green" : "text-console-sm text-status-orange"} data-invite-note>{c.inviteNote.text}</p>}
          </form>
      )}

      <ConfirmDialog
        open={!!d}
        title={d ? dialogTitle(d.kind, d.target, d.to, d.grant) : ""}
        description={d ? dialogDescription(d.kind, d.target) : undefined}
        confirmLabel={d ? dialogConfirmLabel(d.kind, d.to) : "Confirm"}
        cancelLabel={d?.unknown ? "Close" : "Cancel"}
        tone={d && (d.kind === "remove" || d.kind === "grant-del") ? "danger" : "default"}
        loading={!!d?.pending}
        confirmDisabled={!d || d.unknown || (d.kind === "role" && !!d.impact?.increases && !d.ack)}
        onConfirm={() => void c.confirm()}
        onCancel={() => c.closeDialog(d?.inst)}
      >
        {d && <DialogBody c={c} d={d} grantsOf={grantsOf} targets={targets} />}
      </ConfirmDialog>
    </div>
  );
}

function dialogTitle(kind: string, t: Member, to: MemberRole | null, g: ScopeGrant | null) {
  if (kind === "role") return `Change role of ${t.email}?`;
  if (kind === "resend") return `Resend the invitation to ${t.email}?`;
  if (kind === "grant-del") return `Remove the ${g ? grantPresetLabel(g.preset) : ""} grant of ${t.email}?`;
  return t.status === "pending" ? `Revoke the invitation to ${t.email}?` : `Remove ${t.email}?`;
}
function dialogDescription(kind: string, t: Member) {
  if (kind === "role") return "Their base role changes. Scoped grants are separate and are not changed.";
  if (kind === "resend") return "A replacement link is issued and the earlier link stops working.";
  if (kind === "grant-del") return "Only this scoped grant is removed. Their base role stays.";
  return t.status === "pending" ? "The invitation link stops working at once." : "They lose access to this event at once.";
}
function dialogConfirmLabel(kind: string, to: MemberRole | null) {
  if (kind === "role") return to ? `Change to ${ROLE_LABEL[to]}` : "Change role";
  if (kind === "resend") return "Issue replacement link";
  if (kind === "grant-del") return "Remove grant";
  return "Confirm";
}

function DialogBody({ c, d, grantsOf, targets }: { c: CollaboratorsApi; d: NonNullable<CollaboratorsApi["dialog"]>; grantsOf: (m: Member) => ScopeGrant[]; targets: ReturnType<typeof Object> | null }) {
  const t = d.target;
  const tg = (targets as { shows: { id: string; label: string }[] | null; departments: string[] | null } | null) ?? null;
  const gs = grantsOf(t);
  return (
    <div className="flex flex-col gap-3 text-console-sm" data-collab-dialog={d.kind}>
      <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1">
        <dt className="text-muted-2">Person</dt><dd className="[overflow-wrap:anywhere]">{t.email}</dd>
        <dt className="text-muted-2">{t.status === "pending" ? "Invited as" : "Role now"}</dt><dd>{ROLE_LABEL[t.role]}{t.status === "pending" ? " (not accepted yet)" : ""}</dd>
        {d.kind === "grant-del" && d.grant && (<><dt className="text-muted-2">Grant</dt><dd className="[overflow-wrap:anywhere]">{grantPresetLabel(d.grant.preset)} at {scopeName(d.grant.kind as ScopeKind, d.grant.scopeId, "", tg)}</dd></>)}
      </dl>

      {d.kind === "role" && d.impact && d.to && (
        <div className="flex flex-col gap-2" data-impact>
          <p>{ROLE_LABEL[t.role]} to {ROLE_LABEL[d.to]}.</p>
          {d.impact.gained.length > 0 && <div data-impact-gained><p className="text-status-orange">Gains these abilities across the whole event:</p><ul className="list-disc pl-5">{words(d.impact.gained).map((w) => <li key={w}>{w}</li>)}</ul></div>}
          {d.impact.widened.length > 0 && <div data-impact-widened><p className="text-status-orange">Now applies across the whole event (before, only at the place named):</p><ul className="list-disc pl-5">{d.impact.widened.map((p) => <li key={p.capability} className="[overflow-wrap:anywhere]">{words([p.capability])[0]} <span className="text-muted-2">(was only at {p.where.join(", ")})</span></li>)}</ul></div>}
          {d.impact.lost.length > 0 && <div data-impact-lost><p className="text-muted">Loses these abilities:</p><ul className="list-disc pl-5">{words(d.impact.lost).map((w) => <li key={w}>{w}</li>)}</ul></div>}
          {d.impact.narrowedToPlaces.length > 0 && <div data-impact-narrowed><p className="text-muted">No longer applies across the whole event, but stays at the place named:</p><ul className="list-disc pl-5">{d.impact.narrowedToPlaces.map((p) => <li key={p.capability} className="[overflow-wrap:anywhere]">{words([p.capability])[0]} <span className="text-muted-2">(still at {p.where.join(", ")})</span></li>)}</ul></div>}
          {d.impact.gained.length === 0 && d.impact.widened.length === 0 && d.impact.lost.length === 0 && d.impact.narrowedToPlaces.length === 0 && <p>No ability changes anywhere, because their scoped grants already cover it.</p>}
          {d.impact.keptGrants.length > 0 && (
            <div className="rounded-panel border border-line-soft px-fit-3 py-2" data-kept-grants>
              <p className="text-muted">They keep {d.impact.keptGrants.length} scoped grant{d.impact.keptGrants.length === 1 ? "" : "s"}, which add to the {ROLE_LABEL[d.to]} role:</p>
              <ul className="list-disc pl-5">{d.impact.keptGrants.map((g, i) => <li key={i} className="[overflow-wrap:anywhere]">{grantPresetLabel(g.preset)} at {g.where}: {words(g.stillAdds).join(", ")}</li>)}</ul>
              {d.to === "viewer" && <p className="text-muted-2 mt-1">So after this they are not read-only. Remove those grants under Scoped access to make them so.</p>}
            </div>
          )}
          {!d.impactComplete && <p role="alert" className="text-status-orange">Their scoped grants couldn&rsquo;t be read, so the result above may understate what they can do.</p>}
          {d.impact.increases && (
            <Checkbox
              checked={d.ack}
              onChange={(v) => c.setAck(v)}
              disabled={d.pending || d.unknown}
              label={`I understand ${t.email} will have more access across the whole event, as listed above.`}
              labelClassName="text-console-sm text-primary"
              className="items-start"
            />
          )}
        </div>
      )}

      {d.kind === "remove" && t.status === "accepted" && (
        <div className="flex flex-col gap-1" data-remove-detail>
          <p>They lose access to this event at once, with their role ({ROLE_LABEL[t.role]}).</p>
          <p>{gs.length > 0 ? `Their ${gs.length} scoped grant${gs.length === 1 ? "" : "s"} are removed with them:` : c.scopes.load === "ready" ? "They have no scoped grants." : "Any scoped grants they hold are removed with them."}</p>
          {gs.length > 0 && <ul className="list-disc pl-5">{gs.map((g) => <li key={g.id} className="[overflow-wrap:anywhere]">{grantPresetLabel(g.preset)} at {scopeName(g.kind, g.scopeId, "", tg)}</li>)}</ul>}
          <p className="text-muted-2">Inviting them again starts from the role you choose, with no earlier scoped access.</p>
        </div>
      )}
      {d.kind === "remove" && t.status === "pending" && <p data-remove-detail>They have not accepted, so they have no access. Anyone holding the link can no longer use it. You can invite them again later.</p>}
      {d.kind === "resend" && <p data-resend-detail>A new link is issued now and the earlier link stops working at once. If you already copied or sent the earlier link, send the new one instead. A new temporary password is emailed if they have no account yet.</p>}

      {d.pending && <p role="status" className="text-muted" data-sending>Sending…</p>}
      {d.unknown && <p role="status" className="text-status-orange" data-collab-unknown>No answer came back in time, so it is not known whether this was applied. It may still be applied. Closing this does not cancel or undo it, and does not send it again. Use Check what the server shows, or Stop tracking, in the notice at the top of Settings.</p>}
      {d.notice && <p role="alert" className="text-status-orange [overflow-wrap:anywhere]">{d.notice}</p>}
    </div>
  );
}

function ScopedAccess({ c, m, grants, targets }: { c: CollaboratorsApi; m: Member; grants: ScopeGrant[]; targets: { shows: { id: string; label: string }[] | null; departments: string[] | null } | null }) {
  const uid = m.userId as string;
  const draft = c.grants[uid] ?? { open: true, preset: "observer" as RolePreset, kind: "show" as ScopeKind, scopeId: "", error: null, customize: false, only: [] as never[], rev: 0 };
  const sc = c.scopes;
  const busy = c.grantBusy(uid);
  const showOpts = (targets?.shows ?? []).map((s) => ({ value: s.id, label: s.label }));
  const depOpts = (targets?.departments ?? []).map((x) => ({ value: x, label: x }));
  const kindOpts = [
    { value: "event", label: "This whole event" },
    { value: "show", label: "One show" },
    { value: "department", label: "One department" },
  ];
  const targetOpts = draft.kind === "show" ? showOpts : draft.kind === "department" ? depOpts : [];
  const targetsUnreadable = draft.kind === "show" ? targets?.shows === null : draft.kind === "department" ? targets?.departments === null : false;
  return (
    <div className="flex flex-col gap-3" data-scoped-access>
      <p className="text-console-meta text-muted-2 max-w-prose">A scoped grant adds abilities for one part of the event on top of the {ROLE_LABEL[m.role]} role. It never takes anything away, and changing the base role does not remove it. Organization-wide grants aren&rsquo;t supported.</p>
      {sc.load === "loading" && <p role="status" className="text-console-sm text-muted">Loading scoped grants…</p>}
      {sc.load === "failed" && <p role="alert" className="text-console-sm text-status-red">Scoped grants couldn&rsquo;t be read. That is not the same as having none, so none can be added or removed until they can be read. <Button size="sm" variant="ghost" onClick={c.refresh}>Try again</Button></p>}
      {sc.stale && <p role="status" className="text-console-meta text-status-orange">These grants may be out of date.</p>}
      {sc.value && !sc.value.enabled && <p role="status" className="text-console-sm text-status-orange">Scoped access isn&rsquo;t enabled on this database yet, so none can be granted.</p>}
      {sc.value?.enabled && (
        <>
          {grants.length === 0 ? <p className="text-console-sm text-muted-2">No scoped grants.</p> : (
            <ul className="flex flex-col gap-2">
              {grants.map((g) => (
                <li key={g.id} className="flex flex-wrap items-start justify-between gap-x-3 gap-y-1 text-console-sm" data-grant={g.id}>
                  <span className="min-w-0 [overflow-wrap:anywhere]"><strong className="font-medium">{grantPresetLabel(g.preset)}</strong> at {scopeName(g.kind, g.scopeId, "", targets)}<span className="block text-console-meta text-muted-2" data-grant-abilities>{g.only === null ? "Gives " : g.only.length === 0 ? "Gives " : "Limited to: "}{grantAbilitiesText(g.only, g.preset)}</span></span>
                  <Button size="sm" variant="danger-minor" onClick={() => c.askGrantDelete(g.id)} disabled={!c.canChange || c.grantDelBusy(g.id) || !!c.dialog} aria-label={`Remove ${grantPresetLabel(g.preset)} grant of ${m.email} at ${scopeName(g.kind, g.scopeId, "", targets)}`}>Remove grant</Button>
                </li>
              ))}
            </ul>
          )}
          <div className="flex flex-col gap-2" data-grant-form>
            <div className="flex flex-wrap items-start gap-2">
              <FormField label="Role to add" className="min-w-0 max-w-full basis-40"><Select value={draft.preset} onChange={(v) => c.setGrant(uid, { preset: v as RolePreset })} options={GRANT_PRESETS.map((p) => ({ value: p.id, label: p.label }))} disabled={!c.canChange} /></FormField>
              <FormField label="Where" className="min-w-0 max-w-full basis-44"><Select value={draft.kind} onChange={(v) => c.setGrant(uid, { kind: v as ScopeKind, scopeId: "" })} options={kindOpts} disabled={!c.canChange} /></FormField>
              {draft.kind !== "event" && (
                <FormField label={draft.kind === "show" ? "Show" : "Department"} className="min-w-0 flex-1 basis-48" error={draft.error ?? undefined}>
                  <Select value={draft.scopeId} onChange={(v) => c.setGrant(uid, { scopeId: v })} options={targetOpts} placeholder={targetOpts.length === 0 ? (targetsUnreadable ? "Couldn’t be read" : draft.kind === "show" ? "No shows yet" : "No departments yet") : "Choose…"} disabled={!c.canChange || targetOpts.length === 0} />
                </FormField>
              )}
              <div className="flex flex-col gap-1.5"><span aria-hidden="true" className="invisible text-console-meta">Action</span><Button size="md" variant="secondary" onClick={() => void c.addGrant(uid)} loading={busy} disabled={!c.canChange || busy || (draft.kind !== "event" && draft.scopeId === "") || !!draftOnly(draft).problem}>Add grant</Button></div>
            </div>
            <div className="flex flex-col gap-2" data-customize>
              <Button size="sm" variant="ghost" className="w-fit" aria-pressed={draft.customize} disabled={!c.canChange} onClick={() => c.setGrant(uid, { customize: !draft.customize, only: draft.customize ? [] : grantAbilityList(draft.preset) })}>Customize abilities</Button>
              {draft.customize && (
                <fieldset className="flex flex-col gap-1 rounded-panel border border-line-soft px-fit-3 py-2" disabled={!c.canChange}>
                  <legend className="px-1 text-console-meta text-muted-2">Abilities to give (only abilities of the {grantPresetLabel(draft.preset)} role are offered)</legend>
                  {grantAbilityList(draft.preset).map((cap) => (
                    <Checkbox
                      key={cap}
                      checked={draft.only.includes(cap)}
                      onChange={(on) => c.setGrant(uid, { only: on ? [...draft.only, cap] : draft.only.filter((x) => x !== cap) })}
                      label={words([cap])[0]}
                      labelClassName="text-console-sm text-primary"
                      className="sm:py-1"
                    />
                  ))}
                </fieldset>
              )}
            </div>
            {(draft.error ?? (draft.customize ? draftOnly(draft).problem : null)) && <p role="alert" className="text-console-meta text-status-red" data-grant-error>{draft.error ?? draftOnly(draft).problem}</p>}
            <p className="text-console-meta text-muted-2 [overflow-wrap:anywhere]" data-grant-preview>
              Will give {m.email} {grantPresetLabel(draft.preset)} {draft.kind === "event" ? "across this whole event" : draft.scopeId === "" ? `at the ${draft.kind} you choose` : `at ${scopeName(draft.kind, draft.scopeId, "", targets)}`}: {draftOnly(draft).problem ? "no abilities chosen yet" : grantAbilitiesText(draftOnly(draft).only, draft.preset)}. These add to their {ROLE_LABEL[m.role]} role; they never take anything away.
            </p>
          </div>
        </>
      )}
    </div>
  );
}

/** Unresolved membership changes, shown at the top of Settings whichever section is open: an outcome that is not known yet cannot be forgotten by browsing away. */
export function CollaboratorNotices({ c }: { c: CollaboratorsApi }) {
  return (
    <div data-collab-notices className="flex flex-col gap-2 empty:hidden mb-4">
      <MutationScope value={c.mutations}><AttemptsFor prefix={COLLAB_ATTEMPT_PREFIX} /></MutationScope>
      {c.denial && <p role="status" className="rounded-panel border border-status-orange/30 px-4 py-3 text-console-sm text-status-orange" data-collab-denial>{c.denial}</p>}
    </div>
  );
}
