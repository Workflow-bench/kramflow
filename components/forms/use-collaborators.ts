"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useNavPrefs } from "@/lib/nav/use-nav-prefs";
import { useScopedOwner, useOwnerAttempts } from "@/lib/forms/use-scoped-owner";
import type { MutationsCtx } from "@/components/cue-sheet/mutation-context";
import { isBoundary, readAccess, readRoster, readScopes, type ReadFailure } from "@/lib/collaborators/read";
import {
  ackGrant, ackInvite, ackOk, ackRemove, ackResend, ackRole, emailProblem, expiryText, grantAbilitiesText, grantAbilityList, normalizeEmail, roleImpact, scopeName,
  type Access, type MemberRole, type Member, type Roster, type RoleImpact, type ScopeGrant, type Scopes,
} from "@/lib/domain/collaborators";
import type { Capability, RolePreset, ScopeKind } from "@/lib/domain/capabilities";

// Settings 04: the working state of Collaborators, held by the Settings PAGE above the section switcher so browsing to another section keeps a typed invitation and any unresolved change.
// Same contracts as Event Details, Defaults and Auditoriums (not a fourth one): scoped to EVENT + ACCOUNT + a never-reused generation (the shared scoped owner), bounded and strictly validated reads
// that are never "empty" when they failed, and the shared mutation lifecycle for every change (a frozen intent, one deadline, strict success proof, pending/refused/unknown, no replay).
//   reads     the roster, the access explanation and (for the owner) the scoped grants are read together and refreshed from the SAME revision, so membership and explanation cannot disagree for long. A failed first read
//             is an error; a failed refresh keeps the same context's last answer marked out of date; a 401/403/404 clears names, tokens, grants and drafts at once.
//   changes   invite, resend, change role, remove or revoke, grant and revoke a scoped grant. Each is made against the version the person saw, the database decides under a row lock, and an unknown outcome stays
//             tracked above every section with a read-only check and a warned Stop tracking. Nothing is ever sent again for the person; a check reports observations, not which request ran.
const READ_MS = 10_000;
const K_INVITE = "collab-invite";
const K_RESEND = "collab-resend:";
const K_ROLE = "collab-role:";
const K_REMOVE = "collab-remove:";
const K_GRANT = "collab-grant:";
const K_GRANT_DEL = "collab-grantdel:";
export const COLLAB_ATTEMPT_PREFIX = "collab-";
export type Risk = "none" | "unsaved" | "sending" | "unknown";

type Load = "idle" | "loading" | "ready" | "failed";
interface Slice<T> { load: Load; value: T | null; failure: ReadFailure | null; stale: boolean }
const blankSlice = <T,>(): Slice<T> => ({ load: "idle", value: null, failure: null, stale: false });
export interface ReadView<T> { load: Load; value: T | null; failure: ReadFailure | null; stale: boolean; busy: boolean }

// The one open confirmation. `inst` is never reused, so a late answer of an earlier confirmation cannot fill or close a newer one. The target is FROZEN: the person confirmed this exact row at this exact version.
type DlgKind = "role" | "remove" | "resend" | "grant-del";
interface Dlg { inst: number; kind: DlgKind; target: Member; to: MemberRole | null; grant: ScopeGrant | null; ack: boolean; notice: string | null }
let DLG_INSTANCE = 0;
export interface DialogView { inst: number; kind: DlgKind; target: Member; to: MemberRole | null; grant: ScopeGrant | null; ack: boolean; notice: string | null; pending: boolean; unknown: boolean; impact: RoleImpact | null; impactComplete: boolean; scopedCount: number }

// `customize` off = the FULL preset (sent as no narrowing). On, `only` is exactly the chosen abilities of that preset; choosing none is not a grant and is not sent. `rev` counts the person's changes, so a late answer clears only what it sent.
export interface GrantDraft { open: boolean; preset: RolePreset; kind: ScopeKind; scopeId: string; error: string | null; customize: boolean; only: Capability[]; rev: number }
const blankGrant = (): GrantDraft => ({ open: false, preset: "observer", kind: "show", scopeId: "", error: null, customize: false, only: [], rev: 0 });
/** What a draft asks for: null = the full preset; a list = exactly those abilities; `problem` when the choice is not a grant. Choosing every ability of the preset is the full preset. */
export function draftOnly(d: Pick<GrantDraft, "preset" | "customize" | "only">): { only: Capability[] | null; problem: string | null } {
  if (!d.customize) return { only: null, problem: null };
  const all = grantAbilityList(d.preset);
  const chosen = all.filter((c) => d.only.includes(c));
  if (chosen.length === 0) return { only: null, problem: "Choose at least one ability, or turn off Customize abilities to grant the full role." };
  return { only: chosen.length === all.length ? null : chosen, problem: null };
}

interface S {
  gen: number; rev: number;
  roster: Slice<Roster>; access: Slice<Access>; scopes: Slice<Scopes>; busy: boolean;
  email: string; role: MemberRole; emailError: string | null; emailRev: number;
  dlg: Dlg | null; grants: Record<string, GrantDraft>;
  notice: string | null; inviteNote: { text: string; tone: "ok" | "warn" } | null; manual: { id: string; link: string } | null; copyFailed: string | null;
}
const blank = (gen: number): S => ({ gen, rev: 0, roster: blankSlice(), access: blankSlice(), scopes: blankSlice(), busy: false, email: "", role: "editor", emailError: null, emailRev: 0, dlg: null, grants: {}, notice: null, inviteNote: null, manual: null, copyFailed: null });

export const deliveryText = (delivery: string, email: string): { text: string; tone: "ok" | "warn" } => {
  switch (delivery) {
    case "sent": return { tone: "ok", text: `Invitation stored for ${email}, and the email service reported it sent. They have not accepted yet. A sent email does not show it was read.` };
    case "not_configured": return { tone: "warn", text: `Invitation stored for ${email}. Email isn't set up on this server, so nothing was emailed. Copy the invitation link and send it yourself.` };
    case "account_failed": return { tone: "warn", text: `Invitation stored for ${email}, but setting up their sign-in failed, so they may not be able to sign in yet and no email was sent. Use Resend to try again.` };
    default: return { tone: "warn", text: `Invitation stored for ${email}, but the email could not be sent. Copy the invitation link and send it yourself, or use Resend.` };
  }
};

const deniedView = <T,>(failure: ReadFailure): ReadView<T> => ({ load: "failed", value: null, failure, stale: false, busy: false });

export interface CollaboratorsApi {
  roster: ReadView<Roster>; access: ReadView<Access>; scopes: ReadView<Scopes>;
  /** Shown above every section after a definitive access refusal while a request was unresolved; names no one. */
  denial: string | null;
  canManage: boolean; /** membership can change on this database (the fenced functions exist) */ canChange: boolean;
  email: string; role: MemberRole; emailError: string | null; inviting: boolean; inviteUnknown: boolean; canInvite: boolean; inviteNote: { text: string; tone: "ok" | "warn" } | null;
  notice: string | null; copyFailed: string | null; manual: { id: string; link: string } | null;
  dialog: DialogView | null;
  grants: Record<string, GrantDraft>;
  /** A change to this row (or this person's grants) is on its way or unresolved: its actions are off. */
  rowBusy: (m: Member) => boolean; grantBusy: (userId: string) => boolean; grantDelBusy: (grantId: string) => boolean;
  risk: Risk; mutations: MutationsCtx;
  activate: () => void; refresh: () => void;
  setEmail: (v: string) => void; setRole: (r: MemberRole) => void; invite: () => Promise<void>;
  askResend: (id: string) => void; askRole: (id: string, to: MemberRole) => void; askRemove: (id: string) => void; askGrantDelete: (grantId: string) => void;
  setAck: (v: boolean) => void; closeDialog: (inst?: number) => void; confirm: () => Promise<void>;
  copyLink: (id: string) => Promise<void>; dismissManual: () => void; dismissNotice: () => void;
  openGrant: (userId: string, open: boolean) => void; setGrant: (userId: string, patch: Partial<GrantDraft>) => void; addGrant: (userId: string) => Promise<void>;
  discardAll: () => void;
}

export function useCollaborators(eventId: string, onDone: (m: string) => void): CollaboratorsApi {
  const { userId } = useNavPrefs();
  const scopeKey = userId ? `collab|${eventId}|${userId}` : "";
  // A definitive access refusal (401/403/404) ends this owner generation: everything private it held, INCLUDING its unresolved-request notices, callbacks, copy fallback and check results, is dropped by giving the
  // section a new generation and a new tracker (the old tracker is disposed, so a late answer of the old generation is silent). The other Settings sections own their own trackers and are not touched. While access is
  // refused nothing is read again by itself; the person's own Try again is the only thing that asks again.
  const [ep, setEp] = useState<{ scope: string; n: number }>({ scope: "", n: 0 });
  const [blocked, setBlocked] = useState<{ scope: string; failure: ReadFailure; unresolved: boolean } | null>(null);
  const epoch = ep.scope === scopeKey ? ep.n : 0;
  const blockedNow = blocked && blocked.scope === scopeKey ? blocked : null;
  const isBlocked = !!blockedNow;
  const { gen, mutations, genRef } = useScopedOwner(scopeKey ? `${scopeKey}|${epoch}` : "");
  const [s, setS] = useState<S>(() => blank(gen));
  if (s.gen !== gen) setS(blank(gen));
  const ref = useRef(s);
  useEffect(() => { ref.current = s; });
  const [wanted, setWanted] = useState(false);
  const activate = useCallback(() => setWanted(true), []);
  const attempts = useOwnerAttempts(mutations);
  const sending = useRef(new Set<string>()); // owner generation + attempt key with a send in this turn (also guards two presses in the same turn)

  // ---- reads: roster, access and (for the owner) scoped grants, from ONE revision ----
  useEffect(() => {
    if (!userId || !wanted || isBlocked) return;
    let live = true;
    const mine = gen;
    const ok = () => live && genRef.current === mine;
    let cut = false; // a definite boundary (401/403/404) on ANY of the reads: nothing from the other reads of this revision may repopulate names, tokens or grants
    const boundary = (f: ReadFailure) => {
      if (cut) return;
      cut = true;
      const unresolved = mutations.tracker.getSnapshot().some((a) => a.phase === "pending" || a.phase === "unknown");
      setBlocked({ scope: scopeKey, failure: f, unresolved });
      setEp((e) => ({ scope: scopeKey, n: (e.scope === scopeKey ? e.n : 0) + 1 }));
    };
    const apply = <T,>(pick: (h: S) => Slice<T>, put: (h: S, v: Slice<T>) => S, r: Awaited<ReturnType<typeof readRoster>> | Awaited<ReturnType<typeof readAccess>> | Awaited<ReturnType<typeof readScopes>>, boundaryReset: boolean) => {
      if (r.kind === "failed" && isBoundary(r.failure) && boundaryReset) { boundary(r.failure); return; }
      setS((h) => {
        if (h.gen !== mine || cut) return h;
        if (r.kind === "ready") return put(h, { load: "ready", value: r.value as T, failure: null, stale: false });
        if (isBoundary(r.failure) && boundaryReset) return h; // handled below, outside this state update
        const cur = pick(h);
        return put(h, cur.value ? { ...cur, load: "ready", stale: true, failure: r.failure } : { load: "failed", value: null, failure: r.failure, stale: false });
      });
    };
    void (async () => {
      const [rr, aa] = await Promise.all([
        readRoster(eventId, READ_MS).then((r) => { if (ok()) apply((h) => h.roster, (h, v) => ({ ...h, roster: v }), r, true); return r; }),
        readAccess(eventId, READ_MS).then((r) => { if (ok()) apply((h) => h.access, (h, v) => ({ ...h, access: v }), r, true); return r; }),
      ]);
      void aa;
      if (!ok()) return;
      if (rr.kind === "ready" && rr.value.yourRole === "owner") {
        const sc = await readScopes(eventId, READ_MS);
        if (ok()) apply((h) => h.scopes, (h, v) => ({ ...h, scopes: v }), sc, true);
      } else if (rr.kind === "ready") {
        setS((h) => (h.gen === mine ? { ...h, scopes: blankSlice() } : h)); // a person who cannot manage never holds scoped grants
      }
      if (ok()) setS((h) => (h.gen === mine && h.busy ? { ...h, busy: false } : h));
    })();
    return () => { live = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- genRef is a ref; the reads are keyed by the owner generation and the revision counter
  }, [eventId, userId, wanted, gen, s.rev, isBlocked]);
  const refresh = useCallback(() => { setBlocked(null); setS((h) => (h.busy ? h : { ...h, busy: true, rev: h.rev + 1 })); }, []);
  const bump = (mine: number) => setS((cur) => (cur.gen === mine ? { ...cur, rev: cur.rev + 1 } : cur)); // every confirmed change refreshes all three reads together

  const firstLoad = wanted && !!userId;
  const view = <T,>(sl: Slice<T>): ReadView<T> => ({ ...sl, load: firstLoad && sl.load === "idle" ? "loading" : sl.load, busy: s.busy || (firstLoad && sl.load === "idle") });
  const roster = s.roster.value;
  const canManage = roster?.yourRole === "owner";
  const canChange = canManage && !!roster?.safe;

  const creating = attempts.some((a) => a.key === K_INVITE && a.phase === "pending");
  const inviteUnknown = attempts.some((a) => a.key === K_INVITE && a.phase === "unknown");
  const live = (a: { phase: string }) => a.phase === "pending" || a.phase === "unknown";
  const rowBusy = (m: Member) => attempts.some((a) => live(a) && (a.key === `${K_RESEND}${m.id}` || a.key === `${K_ROLE}${m.id}` || a.key === `${K_REMOVE}${m.id}`)) || (m.userId ? attempts.some((a) => live(a) && a.key === `${K_GRANT}${m.userId}`) : false);
  const grantBusy = (u: string) => attempts.some((a) => live(a) && a.key === `${K_GRANT}${u}`);
  const grantDelBusy = (g: string) => attempts.some((a) => live(a) && a.key === `${K_GRANT_DEL}${g}`);
  const problem = emailProblem(s.email);
  const canInvite = canChange && s.email.trim() !== "" && !problem && !creating && !inviteUnknown;
  const short = (t: string, n = 40) => (t.length > n ? `${t.slice(0, n)}…` : t);

  const setEmail = useCallback((v: string) => setS((h) => ({ ...h, email: v, emailRev: h.emailRev + 1, emailError: null, inviteNote: null })), []);
  const setRole = useCallback((r: MemberRole) => setS((h) => ({ ...h, role: r })), []);

  // ---- invite ----
  const invite = useCallback(async () => {
    const h = ref.current;
    if (!h.roster.value || h.roster.value.yourRole !== "owner" || !h.roster.value.safe || h.email.trim() === "" || emailProblem(h.email)) return;
    const sentEmail = normalizeEmail(h.email), sentRole = h.role, sentRev = h.emailRev; // frozen: later typing is a newer revision
    const mine = h.gen;
    const lock = `${mine}|${K_INVITE}`;
    if (sending.current.has(lock)) return;
    sending.current.add(lock);
    const tracker = mutations.tracker;
    try {
      await mutations.run({
        key: K_INVITE,
        label: `Invite ${short(sentEmail, 50)} as ${sentRole}`,
        url: `/api/events/${encodeURIComponent(eventId)}/collaborators`,
        method: "POST",
        body: { email: sentEmail, role: sentRole },
        okMessage: "Invitation stored",
        confirms: (j) => {
          const a = ackInvite(j, sentEmail, sentRole);
          if (!a) return false;
          const note = deliveryText(a.delivery, sentEmail);
          setS((cur) => (cur.gen === mine ? { ...cur, email: cur.emailRev === sentRev ? "" : cur.email, emailError: null, inviteNote: { text: `${note.text}${a.replaced ? " An invitation to this address already existed; its earlier link no longer works." : ""}`, tone: note.tone } } : cur));
          if (genRef.current === mine) onDone(note.tone === "ok" ? "Invitation stored and emailed" : "Invitation stored");
          bump(mine);
          return true;
        },
        onRefused: (r) => {
          if (genRef.current !== mine) return;
          const at = tracker.attemptFor(K_INVITE);
          if (at) tracker.dismiss(at.id);
          const fieldError = r.errors?.email || null;
          setS((cur) => (cur.gen === mine ? { ...cur, emailError: fieldError, notice: fieldError ? null : `${r.message}` } : cur));
        },
        check: async () => {
          const rd = await readRoster(eventId, READ_MS);
          if (rd.kind !== "ready") throw new Error("unreadable");
          const hit = [...rd.value.invites, ...rd.value.members].filter((m) => m.email.toLowerCase() === sentEmail);
          return hit.length === 0 ? `No invitation or member with ${sentEmail} is listed now. That does not show whether your request is still on its way, was refused, or never arrived. Nothing was sent again.` : `${sentEmail} is listed now (${hit.map((m) => `${m.role}, ${m.status}`).join("; ")}). A listing does not show which request created it, or whether yours did. Nothing was sent again.`;
        },
        stopWarning: "The invitation may still have been stored, and an email may already have gone out. Read the list before inviting this address again.",
      });
    } finally {
      sending.current.delete(lock);
    }
  }, [eventId, mutations, genRef, onDone]);

  // ---- confirmations ----
  const find = (id: string) => [...(ref.current.roster.value?.members ?? []), ...(ref.current.roster.value?.invites ?? [])].find((m) => m.id === id);
  const openDlg = (make: (inst: number) => Dlg | null) => {
    const h = ref.current;
    if (h.dlg || !h.roster.value?.safe || h.roster.value.yourRole !== "owner") return; // one confirmation at a time
    const d = make(++DLG_INSTANCE);
    if (!d) return;
    const mine = h.gen;
    setS((cur) => (cur.gen === mine && !cur.dlg ? { ...cur, notice: null, dlg: d } : cur));
  };
  const lockedKeys = (m: Member) => [`${K_RESEND}${m.id}`, `${K_ROLE}${m.id}`, `${K_REMOVE}${m.id}`, ...(m.userId ? [`${K_GRANT}${m.userId}`] : [])];
  const unresolved = (m: Member) => lockedKeys(m).some((k) => mutations.tracker.attemptFor(k));
  const askResend = useCallback((id: string) => openDlg((inst) => { const m = find(id); return m && m.status === "pending" && m.version !== null && !unresolved(m) ? { inst, kind: "resend", target: m, to: null, grant: null, ack: false, notice: null } : null; }), [mutations]); // eslint-disable-line react-hooks/exhaustive-deps
  const askRole = useCallback((id: string, to: MemberRole) => openDlg((inst) => { const m = find(id); return m && m.status === "accepted" && m.version !== null && m.role !== to && !unresolved(m) ? { inst, kind: "role", target: m, to, grant: null, ack: false, notice: null } : null; }), [mutations]); // eslint-disable-line react-hooks/exhaustive-deps
  const askRemove = useCallback((id: string) => openDlg((inst) => { const m = find(id); return m && m.version !== null && !unresolved(m) ? { inst, kind: "remove", target: m, to: null, grant: null, ack: false, notice: null } : null; }), [mutations]); // eslint-disable-line react-hooks/exhaustive-deps
  const askGrantDelete = useCallback((grantId: string) => openDlg((inst) => {
    const g = ref.current.scopes.value?.grants.find((x) => x.id === grantId);
    const m = g ? (ref.current.roster.value?.members ?? []).find((x) => x.userId === g.userId) : undefined;
    return g && m && !mutations.tracker.attemptFor(`${K_GRANT_DEL}${g.id}`) ? { inst, kind: "grant-del", target: m, to: null, grant: g, ack: false, notice: null } : null;
  }), [mutations]);  
  // Closing only hides THIS confirmation (by its instance when given). It never cancels, settles or resends a request: a change that is on its way or unresolved stays tracked above every section.
  const closeDialog = useCallback((inst?: number) => setS((h) => (h.dlg && (inst === undefined || h.dlg.inst === inst) ? { ...h, dlg: null } : h)), []);
  const setAck = useCallback((v: boolean) => setS((h) => (h.dlg ? { ...h, dlg: { ...h.dlg, ack: v } } : h)), []);

  const scopedOf = (userId2: string | null) => (userId2 ? ref.current.scopes.value?.grants.filter((g) => g.userId === userId2) ?? [] : []);
  const nameOf = (kind: ScopeKind, id: string) => scopeName(kind, id, "", ref.current.scopes.value?.targets ?? null);

  const confirm = useCallback(async () => {
    const h = ref.current;
    const d = h.dlg;
    if (!d || !h.roster.value?.safe) return;
    const t = d.target;
    const mine = h.gen;
    const dlgOpen = (cur: S) => cur.gen === mine && cur.dlg?.inst === d.inst;
    const closeIfMine = (cur: S): S => (dlgOpen(cur) ? { ...cur, dlg: null } : cur);
    const tracker = mutations.tracker;
    const base = `/api/events/${encodeURIComponent(eventId)}`;
    const who = short(t.email, 50);
    let key: string, label: string, url: string, method: "POST" | "PATCH" | "DELETE", body: unknown, okMessage: string, confirms: (j: unknown) => boolean, stopWarning: string, check: () => Promise<string>;
    const say = (text: string) => setS((cur) => (cur.gen === mine ? (dlgOpen(cur) ? { ...cur, dlg: { ...cur.dlg!, notice: text } } : { ...cur, notice: text }) : cur));
    const checkRow = async (describe: (m: Member | undefined, now: Roster) => string) => { const rd = await readRoster(eventId, READ_MS); if (rd.kind !== "ready") throw new Error("unreadable"); return describe([...rd.value.members, ...rd.value.invites].find((m) => m.id === t.id), rd.value); };
    if (t.version === null && d.kind !== "grant-del") return;
    if (d.kind === "resend") {
      key = `${K_RESEND}${t.id}`; label = `Resend the invitation to ${who}`; url = `${base}/collaborators/${t.id}/resend`; method = "POST"; body = { expectedVersion: t.version }; okMessage = "Replacement invitation issued";
      confirms = (j) => { const a = ackResend(j, t.id, t.version as number); if (!a) return false; const n = deliveryText(a.delivery, t.email); setS((cur) => closeIfMine({ ...cur, inviteNote: cur.gen === mine ? { text: `${n.text} The earlier link no longer works.`, tone: n.tone } : cur.inviteNote })); if (genRef.current === mine) onDone("Replacement invitation issued"); bump(mine); return true; };
      stopWarning = "The replacement may already have been issued, so the link you copied earlier may no longer work. Read the list before resending again.";
      check = () => checkRow((m) => !m ? `${t.email} is not listed now. That does not show what happened to this resend.` : m.status !== "pending" ? `${t.email} is listed as ${m.status} now. That does not show what happened to this resend.` : `The invitation is listed with version ${m.version ?? "unknown"} (it was ${t.version} when you opened this). A higher version suggests the link was replaced, but not by which request. Nothing was sent again.`);
    } else if (d.kind === "role") {
      const to = d.to as MemberRole;
      const impact = roleImpact(t.role, to, scopedOf(t.userId), nameOf);
      if (impact.increases && !d.ack) return;
      key = `${K_ROLE}${t.id}`; label = `Change ${who} from ${t.role} to ${to}`; url = `${base}/collaborators/${t.id}`; method = "PATCH"; body = { expectedVersion: t.version, role: to }; okMessage = "Role changed";
      confirms = (j) => { const a = ackRole(j, t.id, t.version as number, to); if (!a) return false; setS((cur) => closeIfMine(cur)); if (genRef.current === mine) onDone(a.changed ? "Role changed" : "Already had that role"); bump(mine); return true; };
      stopWarning = "The role may already have changed. Read the list before changing it again.";
      check = () => checkRow((m) => !m ? `${t.email} is not listed now. That does not show what happened to this role change.` : `${t.email} is listed as ${m.role}, version ${m.version ?? "unknown"} (it was ${t.role}, version ${t.version} when you opened this). That does not show which request made it so.`);
    } else if (d.kind === "remove") {
      key = `${K_REMOVE}${t.id}`; label = t.status === "pending" ? `Revoke the invitation to ${who}` : `Remove ${who}`; url = `${base}/collaborators/${t.id}?expectedVersion=${t.version}`; method = "DELETE"; body = undefined; okMessage = t.status === "pending" ? "Invitation revoked" : "Member removed";
      confirms = (j) => { const a = ackRemove(j, t.id, t.status); if (!a) return false; setS((cur) => closeIfMine(cur)); if (genRef.current === mine) onDone(t.status === "pending" ? "Invitation revoked" : "Member removed"); bump(mine); return true; };
      stopWarning = t.status === "pending" ? "The invitation may already be revoked. Read the list before revoking or re-inviting." : "The person may already have been removed. Read the list before removing or re-inviting them.";
      check = () => checkRow((m) => !m ? `${t.email} is not listed now. That does not show which request removed it.` : `${t.email} is still listed (${m.role}, ${m.status}, version ${m.version ?? "unknown"}). That cannot tell whether your request is still on its way, was refused, or never arrived.`);
    } else {
      const g = d.grant as ScopeGrant;
      key = `${K_GRANT_DEL}${g.id}`; label = `Remove the ${g.preset} grant of ${who}`; url = `${base}/scopes?id=${encodeURIComponent(g.id)}`; method = "DELETE"; body = undefined; okMessage = "Grant removed";
      confirms = (j) => { if (!ackOk(j)) return false; setS((cur) => closeIfMine(cur)); if (genRef.current === mine) onDone("Grant removed"); bump(mine); return true; };
      stopWarning = "The grant may already be removed. Read the list before removing it again.";
      check = async () => { const rd = await readScopes(eventId, READ_MS); if (rd.kind !== "ready") throw new Error("unreadable"); return rd.value.grants.some((x) => x.id === g.id) ? "The grant is still listed. That cannot tell whether your request is still on its way, was refused, or never arrived." : "The grant is not listed now. That does not show which request removed it."; };
    }
    const lock = `${mine}|${key}`;
    if (sending.current.has(lock)) return;
    sending.current.add(lock);
    try {
      await mutations.run({
        key, label, url, method, ...(body !== undefined ? { body } : {}), okMessage, confirms, check, stopWarning,
        onRefused: (r) => {
          if (genRef.current !== mine) return;
          const at = tracker.attemptFor(key);
          if (at) tracker.dismiss(at.id);
          const cur = (r.body as { current?: unknown } | undefined)?.current;
          if (r.code === "collaborator_conflict" || r.code === "collaborator_gone" || r.code === "collaborator_not_pending" || r.code === "collaborator_not_accepted") {
            // The row changed (or went) elsewhere: only THIS confirmation closes, the list is read again, and the person decides again. Nothing was changed.
            setS((c2) => (c2.gen === mine ? { ...closeIfMine(c2), notice: `${r.message} The list was refreshed; review it and try again.` } : c2));
            void cur; bump(mine); return;
          }
          say(r.message);
        },
      });
    } finally {
      sending.current.delete(lock);
    }
     
  }, [eventId, mutations, genRef, onDone]);

  // ---- scoped grants ----
  const openGrant = useCallback((u: string, open: boolean) => setS((h) => ({ ...h, grants: { ...h.grants, [u]: { ...(h.grants[u] ?? blankGrant()), open, error: null } } })), []);
  const setGrant = useCallback((u: string, patch: Partial<GrantDraft>) => setS((h) => { const cur = h.grants[u] ?? blankGrant(); const reset = patch.preset !== undefined && patch.preset !== cur.preset ? { customize: false, only: [] as Capability[] } : {}; return { ...h, grants: { ...h.grants, [u]: { ...cur, ...patch, ...reset, error: null, rev: cur.rev + 1 } } }; }), []);
  const addGrant = useCallback(async (u: string) => {
    const h = ref.current;
    const d = h.grants[u];
    const m = (h.roster.value?.members ?? []).find((x) => x.userId === u);
    if (!d || !m || !h.roster.value?.safe || h.roster.value.yourRole !== "owner") return;
    const kind = d.kind, scopeId = kind === "event" ? "" : d.scopeId; // the event id is filled in by the section from the page's own event; here only a chosen show/department counts
    const narrowing = draftOnly(d);
    if (narrowing.problem) { setS((cur) => (cur.gen === h.gen ? { ...cur, grants: { ...cur.grants, [u]: { ...cur.grants[u], error: narrowing.problem } } } : cur)); return; }
    const want = { userId: u, preset: d.preset, kind, scopeId: kind === "event" ? eventId : scopeId, only: narrowing.only };
    const sentRev = d.rev; // frozen: later changes to the draft are a newer revision
    if (kind !== "event" && scopeId.trim() === "") { setS((cur) => (cur.gen === h.gen ? { ...cur, grants: { ...cur.grants, [u]: { ...cur.grants[u], error: kind === "show" ? "Choose a show." : "Choose a department." } } } : cur)); return; }
    const mine = h.gen;
    const key = `${K_GRANT}${u}`;
    const lock = `${mine}|${key}`;
    if (sending.current.has(lock)) return;
    sending.current.add(lock);
    const tracker = mutations.tracker;
    const where = nameOf(want.kind, want.scopeId);
    try {
      await mutations.run({
        key, label: `Give ${short(m.email, 40)} the ${want.preset} role at ${where}${want.only ? ` (${want.only.length} chosen abilit${want.only.length === 1 ? "y" : "ies"})` : ""}`,
        url: `/api/events/${encodeURIComponent(eventId)}/scopes`, method: "POST",
        body: { userId: u, rolePreset: want.preset, scopeKind: want.kind, scopeId: want.scopeId, ...(want.only ? { only: want.only } : {}) },
        okMessage: "Access granted",
        confirms: (j) => { const a = ackGrant(j, want); if (!a) return false; setS((cur) => (cur.gen === mine ? { ...cur, grants: { ...cur.grants, [u]: cur.grants[u]?.rev === sentRev ? { ...blankGrant(), open: true } : cur.grants[u] } } : cur)); if (genRef.current === mine) onDone(a.replayed ? "That exact grant already existed" : "Access granted"); bump(mine); return true; },
        onRefused: (r) => { if (genRef.current !== mine) return; const at = tracker.attemptFor(key); if (at) tracker.dismiss(at.id); const stored = (r.body as { current?: { only?: Capability[] | null } } | undefined)?.current; const detail = r.code === "grant_conflict" && stored && (stored.only === null || Array.isArray(stored.only)) ? ` Stored now: ${grantAbilitiesText(stored.only, want.preset)}.` : ""; setS((cur) => (cur.gen === mine ? { ...cur, grants: { ...cur.grants, [u]: { ...(cur.grants[u] ?? blankGrant()), error: `${r.message}${detail}` } } } : cur)); },
        check: async () => { const rd = await readScopes(eventId, READ_MS); if (rd.kind !== "ready") throw new Error("unreadable"); const n = rd.value.grants.filter((g) => g.userId === u && g.preset === want.preset && g.kind === want.kind && g.scopeId === want.scopeId).length; return n > 0 ? "A grant of that role at that place is listed now (its abilities may differ from what you asked). That does not show which request created it." : "No matching grant is listed now. That does not show whether your request is still on its way, was refused, or never arrived."; },
        stopWarning: "The grant may already exist. Read the list before granting it again.",
      });
    } finally {
      sending.current.delete(lock);
    }
     
  }, [eventId, mutations, genRef, onDone]);

  // ---- copy ----
  const copyLink = useCallback(async (id: string) => {
    const h = ref.current;
    const m = h.roster.value?.invites.find((x) => x.id === id);
    if (!m?.token || h.roster.value?.yourRole !== "owner") return; // only an authorised manager is ever offered the link
    const link = `${window.location.origin}/invite/${m.token}`;
    const mine = h.gen;
    try {
      await navigator.clipboard.writeText(link);
      if (genRef.current === mine) { setS((cur) => (cur.gen === mine ? { ...cur, copyFailed: null, manual: null } : cur)); onDone("Invite link copied"); }
    } catch {
      // Never announce success before the clipboard resolved: say it failed, and offer the link to copy by hand.
      setS((cur) => (cur.gen === mine ? { ...cur, copyFailed: `The link was not copied. Your browser didn't allow it. Select the link below and copy it yourself.`, manual: { id, link } } : cur));
    }
  }, [genRef, onDone]);
  const dismissManual = useCallback(() => setS((h) => ({ ...h, manual: null, copyFailed: null })), []);
  const dismissNotice = useCallback(() => setS((h) => ({ ...h, notice: null })), []);

  const anyGrantDraft = Object.values(s.grants).some((g) => g.open && (g.scopeId !== "" || g.customize));
  const unknown = attempts.some((a) => a.key.startsWith(COLLAB_ATTEMPT_PREFIX) && a.phase === "unknown");
  const sendingNow = attempts.some((a) => a.key.startsWith(COLLAB_ATTEMPT_PREFIX) && a.phase === "pending");
  const risk: Risk = unknown ? "unknown" : sendingNow ? "sending" : s.email.trim() !== "" || anyGrantDraft ? "unsaved" : "none";
  const discardAll = useCallback(() => setS((h) => ({ ...h, email: "", emailError: null, dlg: null, grants: {}, manual: null, copyFailed: null, inviteNote: null, notice: null })), []);

  const dialog: DialogView | null = useMemo(() => {
    const d = s.dlg;
    if (!d) return null;
    const keys = d.kind === "grant-del" ? [`${K_GRANT_DEL}${d.grant!.id}`] : lockedKeys(d.target);
    const mine = attempts.filter((a) => keys.includes(a.key));
    const scoped = (d.target.userId ? s.scopes.value?.grants.filter((g) => g.userId === d.target.userId) : null) ?? [];
    const impact = d.kind === "role" && d.to ? roleImpact(d.target.role, d.to, scoped, (k, i) => scopeName(k, i, "", s.scopes.value?.targets ?? null)) : null;
    return { inst: d.inst, kind: d.kind, target: d.target, to: d.to, grant: d.grant, ack: d.ack, notice: d.notice, pending: mine.some((a) => a.phase === "pending"), unknown: mine.some((a) => a.phase === "unknown"), impact, impactComplete: s.scopes.load === "ready", scopedCount: scoped.length };
  }, [s.dlg, s.scopes, attempts]);  

  return {
    roster: blockedNow ? deniedView<Roster>(blockedNow.failure) : view(s.roster), access: blockedNow ? deniedView<Access>(blockedNow.failure) : view(s.access), scopes: blockedNow ? deniedView<Scopes>(blockedNow.failure) : view(s.scopes), canManage, canChange,
    denial: blockedNow?.unresolved ? "Access to this event's people was withdrawn. A request you sent just before may still finish; nothing here can cancel or undo it, and it can no longer be tracked from here." : null,
    email: s.email, role: s.role, emailError: s.emailError ?? problem, inviting: creating, inviteUnknown, canInvite, inviteNote: s.inviteNote,
    notice: s.notice, copyFailed: s.copyFailed, manual: s.manual, dialog, grants: s.grants, rowBusy, grantBusy, grantDelBusy, risk, mutations,
    activate, refresh, setEmail, setRole, invite, askResend, askRole, askRemove, askGrantDelete, setAck, closeDialog, confirm, copyLink, dismissManual, dismissNotice, openGrant, setGrant, addGrant, discardAll,
  };
}

export { expiryText };
