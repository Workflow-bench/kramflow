"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { Assertion, Assignment, MediaAsset, Requirement } from "@/lib/domain/requirements";
import { useCreateMutations } from "@/components/cue-sheet/mutation-context";
import { CACHE_MAX_AGE_MS, clearOffline, identityEpoch, isRefusal, readOffline, useSessionIdentity, writeOffline } from "@/lib/readiness-cache";
import type { RunResult } from "@/lib/plan/mutation-tracker";

// Client access to show readiness. Reads the server snapshot and sends commands through the shared mutation lifecycle
// (lib/plan/mutation-tracker.ts): every attempt has a frozen id and payload, one deadline over headers AND body, an unknown outcome is never
// reported as success or as "nothing happened", nothing is sent again automatically, and a second press of the same intent is blocked while
// the first has no confirmed outcome. Reading is separate from writing: a failed or slow re-read never changes what a command's answer was.
export interface PersonRow { id: string; name: string; department: string | null; userId: string | null; version: number; removedAt: string | null }
export interface EssentialRow { key: string; body: string; audience: "crew" | "all"; assetId: string | null; version: number; updatedAt: string; updatedByName: string | null }
export interface Perm { assert: boolean; specialist: boolean; override: boolean; manage: boolean }

export interface Snapshot {
  serverNow: string;
  planVersion: number | null;
  basis: { status: "unavailable" | "none" | "matches" | "changed"; versionNumber?: number };
  userId: string;
  myPersonIds: string[];
  requirements: Requirement[];
  assignments: Assignment[];
  assertions: Assertion[];
  people: PersonRow[];
  media: MediaAsset[];
  essentials: EssentialRow[];
  perms: Record<string, Perm>;
  can: { manage: boolean; contacts: boolean; manageContacts: boolean; review: boolean; assert: boolean; linkAccounts: boolean; nameOwner: boolean };
}

export interface CachedEssentials {
  savedAt: number;
  planVersion: number | null;
  essentials: EssentialRow[];
  media: { id: string; name: string; version: number; locationUrl: string | null; fallbackVersion: number | null; fallbackCachedAt: string | null }[];
}

export type ReadinessLoad =
  | { kind: "loading" }
  | { kind: "disabled"; note: string }
  /** The server said no (signed out, not a member, role removed). Nothing from an earlier session or identity is offered. */
  | { kind: "refused"; message: string }
  /** The server could not be reached or answered badly. Only then is this identity's own saved copy offered. */
  | { kind: "error"; message: string; cached: CachedEssentials | null }
  | { kind: "ready"; snap: Snapshot; fetchedAt: number; /** server time minus this device's time when it was read, so ages are judged on the server's clock */ offsetMs: number; refreshError: string | null };

export { CACHE_MAX_AGE_MS };
/** This identity's own saved copy of the essentials for this event (null when none, expired, another account's, or nobody is signed in). */
export function readCache(eventId: string): CachedEssentials | null {
  const c = readOffline<Omit<CachedEssentials, "savedAt">>("essentials", eventId);
  return c ? { ...c.data, savedAt: c.savedAt } : null;
}
/** Remove every offline copy on this device (sign-out, refusal, identity change). */
export function clearReadinessCaches() {
  clearOffline();
}
function writeCache(eventId: string, snap: Snapshot): void {
  writeOffline("essentials", eventId, snap.userId, {
    planVersion: snap.planVersion,
    essentials: snap.essentials,
    media: snap.media.filter((m) => m.essential && !m.removedAt).map((m) => ({ id: m.id, name: m.name, version: m.version, locationUrl: m.locationUrl, fallbackVersion: m.fallbackVersion, fallbackCachedAt: m.fallbackCachedAt })),
  });
}

export type CommandResult = { ok: true; body: Record<string, unknown> } | { ok: false; status: number; code: string | null; error: string; body: Record<string, unknown>; /** The attempt's key, so a caller can be told if an unknown outcome is later confirmed. */ key?: string };
export const newId = (): string => (typeof crypto !== "undefined" && "randomUUID" in crypto ? crypto.randomUUID() : "00000000-0000-4000-8000-" + Math.random().toString(16).slice(2, 14).padEnd(12, "0"));

const REFRESH_MS = 30_000;
/** A read (headers and body) that has not finished in this long is given up on; whatever is on screen stays and says so. */
export const READ_DEADLINE_MS = 10_000;

/** fetch + JSON with ONE deadline over the whole read. Rejects on timeout (the request is aborted). */
export async function boundedJson(url: string, ms = READ_DEADLINE_MS): Promise<{ status: number; ok: boolean; json: unknown }> {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), ms);
  try {
    const res = await fetch(url, { cache: "no-store", signal: ctl.signal });
    const json = await res.json().catch(() => null);
    return { status: res.status, ok: res.ok, json };
  } finally {
    clearTimeout(t);
  }
}

/** What a person is told about a command, by intent: a second attempt at the SAME intent is blocked while the first has no confirmed outcome. */
export function intentKey(cmd: Record<string, unknown>): string {
  const op = String(cmd.op);
  if (op === "assert") return `readiness:assert:${cmd.requirementId}:${cmd.stage}:${cmd.assignmentId ?? "-"}:${cmd.outcome}`;
  if (op === "call.issue") return `readiness:call.issue:${[...(cmd.assignmentIds as string[])].sort().join(",")}`;
  if (op.startsWith("call.")) return `readiness:${op}:${cmd.assignmentId}`;
  if (op === "essential.save") return `readiness:essential.save:${cmd.key}`;
  return `readiness:${op}:${cmd.id}`;
}

const LABEL: Record<string, string> = {
  "requirement.save": "Save the requirement", "requirement.remove": "Remove the requirement", "assignment.save": "Save the assignment", "assignment.remove": "Remove the assignment",
  assert: "Record the statement", "call.invite": "Invite", "call.issue": "Issue the call", "call.respond": "Answer the invitation", "call.acknowledge": "Acknowledge the call",
  "person.save": "Save the person", "media.save": "Save the file reference", "media.replace": "Replace the file", "media.review": "Review the file", "media.access": "Record the access check",
  "media.cache": "Record the held copy", "essential.save": "Save the essential",
};

export function useReadiness(eventId: string) {
  const identity = useSessionIdentity();
  const [state, setState] = useState<{ id: string | null | undefined; load: ReadinessLoad }>({ id: undefined, load: { kind: "loading" } });
  // A load made for another identity is never shown: it reads as "loading" until this identity's own read lands.
  const load: ReadinessLoad = state.id === identity ? state.load : { kind: "loading" };
  const seq = useRef(0);
  const invalidate = useCallback(() => void seq.current++, []); // an answer still on its way is ignored
  const alive = useRef(false);
  const identityRef = useRef(identity);
  const snapRef = useRef<Snapshot | null>(null);
  const refreshRef = useRef<() => Promise<void>>(async () => {});

  const refresh = useCallback((): Promise<void> => {
    const mine = ++seq.current;
    const epoch = identityEpoch();
    const idAtStart = identityRef.current;
    const current = () => alive.current && mine === seq.current && epoch === identityEpoch();
    const put = (l: ReadinessLoad | ((prev: ReadinessLoad) => ReadinessLoad)) => setState((p) => ({ id: idAtStart, load: typeof l === "function" ? l(p.id === idAtStart ? p.load : { kind: "loading" }) : l }));
    return boundedJson(`/api/events/${encodeURIComponent(eventId)}/readiness`)
      .then(({ status, ok, json }) => {
        if (!current()) return; // superseded, unmounted, or the signed-in identity changed meanwhile: this answer is not used and nothing is kept
        const data = json as (Record<string, unknown> & { ok?: boolean; enabled?: boolean; note?: string }) | null;
        if (isRefusal(status)) {
          // The server said no. That is not "offline": drop what is in memory and on the device, and show no copy.
          snapRef.current = null;
          clearOffline();
          return put({ kind: "refused", message: "You don't have access to this event's readiness (you may be signed out, or your access was removed). Nothing from an earlier session is shown." });
        }
        if (!ok || !data || data.ok !== true) throw new Error(`readiness read failed (${status})`);
        if (data.enabled === false) return put({ kind: "disabled", note: data.note ?? "Show readiness isn't installed on this database." });
        const snap = data as unknown as Snapshot;
        snapRef.current = snap;
        writeCache(eventId, snap);
        const at = Date.now();
        put({ kind: "ready", snap, fetchedAt: at, offsetMs: Date.parse(snap.serverNow) - at, refreshError: null });
      })
      .catch(() => {
        if (!current()) return;
        // Could not be reached (or answered badly): keep the last good data and say so; with none, offer THIS identity's own saved copy.
        put((prev) => (prev.kind === "ready" ? { ...prev, refreshError: "Couldn't refresh. Showing what this screen last received." } : { kind: "error", message: "Couldn't load show readiness.", cached: readCache(eventId) }));
      });
  }, [eventId]);
  useEffect(() => {
    refreshRef.current = refresh;
  }, [refresh]);

  const appliedCbs = useRef(new Map<string, (() => void)[]>());
  const mutations = useCreateMutations((a) => {
    void refreshRef.current();
    const cbs = a ? appliedCbs.current.get(a.key) : undefined;
    if (a && cbs) {
      appliedCbs.current.delete(a.key);
      for (const f of cbs) f();
    }
  });
  const whenApplied = useCallback((key: string, cb: () => void) => void appliedCbs.current.set(key, [...(appliedCbs.current.get(key) ?? []), cb]), []);

  useEffect(() => {
    alive.current = true;
    identityRef.current = identity;
    void refresh();
    const t = setInterval(() => document.visibilityState === "visible" && void refresh(), REFRESH_MS);
    const onVis = () => document.visibilityState === "visible" && void refresh();
    document.addEventListener("visibilitychange", onVis);
    return () => {
      alive.current = false;
      invalidate(); // an answer still on its way is ignored
      clearInterval(t);
      document.removeEventListener("visibilitychange", onVis);
    };
  }, [refresh, identity, invalidate]);

  const [busy, setBusy] = useState(false);
  /** Send one command through the shared lifecycle. The outcome is the COMMAND's: a slow or failed re-read afterwards never changes it. */
  const run = useCallback(
    async (cmd: Record<string, unknown>): Promise<CommandResult> => {
      setBusy(true);
      try {
        let answer: Record<string, unknown> = {};
        const r: RunResult = await mutations.run({
          key: intentKey(cmd),
          label: LABEL[String(cmd.op)] ?? "Save",
          detail: typeof cmd.note === "string" && cmd.note ? cmd.note : undefined,
          url: `/api/events/${encodeURIComponent(eventId)}/readiness`,
          method: "POST",
          body: cmd,
          confirms: (j) => {
            const o = (j ?? {}) as Record<string, unknown>;
            if (o.ok === true) answer = o;
            return o.ok === true;
          },
          okMessage: "Saved.",
          check: async () => {
            const note = await checkOf(eventId, cmd);
            void refreshRef.current(); // a read-only look, so the screen shows what the server holds; it does not change the attempt's outcome
            return note;
          },
        });
        if (r.kind === "ok") return { ok: true, body: answer };
        const code = r.kind === "refused" ? (r.code ?? null) : r.kind === "unknown" ? "unknown" : "blocked";
        return { ok: false, status: r.kind === "refused" ? 400 : 0, code, error: r.message, body: {}, key: intentKey(cmd) };
      } finally {
        setBusy(false);
      }
    },
    [eventId, mutations]
  );

  return { load, busy, refresh, run, mutations, whenApplied };
}

/** Read-only: does the server show THIS command's own record? Claims only what was seen: a record under this attempt's id, or that it is not shown now. */
async function checkOf(eventId: string, cmd: Record<string, unknown>): Promise<string> {
  const { ok, json } = await boundedJson(`/api/events/${encodeURIComponent(eventId)}/readiness`);
  const d = json as Record<string, unknown> | null;
  if (!ok || !d || d.ok !== true || !Array.isArray(d.requirements)) return "Couldn't read the current state. This still doesn't tell us whether it was applied.";
  const has = (list: unknown, id: unknown) => Array.isArray(list) && list.some((x) => (x as { id?: string }).id === id);
  const op = String(cmd.op);
  const byId: Record<string, string> = { assert: "assertions", "requirement.save": "requirements", "assignment.save": "assignments", "person.save": "people", "media.save": "media" };
  const list = byId[op];
  if (list && cmd.expectedVersion == null) {
    return has(d[list], cmd.id) ? "The server shows this record: it was applied." : "The server does not show this record now. It may still arrive, or it may not have been applied.";
  }
  return "Re-read the screen. This kind of change has no record of its own to look for, so compare what you see with what you meant to do before trying again.";
}
