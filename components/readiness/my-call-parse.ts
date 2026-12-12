import { CALL_LABEL, type Assignment, type NextCall } from "@/lib/domain/requirements";
import type { MyAppearance } from "@/lib/domain/personal";
import type { EssentialRow } from "@/lib/use-readiness";

/** What the personal page draws. Everything here is checked by `parseMe` BEFORE it is shown or kept on the device. */
export interface MeData {
  ok: true;
  enabled: true;
  userId: string;
  serverNow: string;
  planVersion: number | null;
  linked: boolean;
  next: NextCall | null;
  calls: NextCall[];
  appearances: MyAppearance[];
  assignments: Assignment[];
  essentials: (EssentialRow & { asset: { name: string; version: number; url: string | null } | null })[];
  /** Per assignment: what the call was and is now, when the server has the history to say so (KF-197). */
  callChanges?: Record<string, { sentence: string; reackRequired: boolean; changes: string[] }>;
}

type O = Record<string, unknown>;
const obj = (v: unknown): v is O => !!v && typeof v === "object" && !Array.isArray(v);
const str = (v: unknown): v is string => typeof v === "string";
const strOrNull = (v: unknown) => v === null || typeof v === "string";
const strOrAbsent = (v: unknown) => v === undefined || v === null || typeof v === "string";
const num = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const numOrNull = (v: unknown) => v === null || num(v);
const strings = (v: unknown): v is string[] => Array.isArray(v) && v.every(str);

const goodCall = (c: unknown): c is NextCall => obj(c) && str(c.assignmentId) && !!c.assignmentId && str(c.requirementId) && str(c.role) && strOrAbsent(c.department) && strOrNull(c.callTime) && strOrNull(c.callLocation) && strOrNull(c.releaseTime)
  && str(c.state) && Object.hasOwn(CALL_LABEL, c.state) && (c.responseOwed === null || c.responseOwed === "accept" || c.responseOwed === "acknowledge") && strOrNull(c.change);
const goodAssignment = (a: unknown): a is Assignment => obj(a) && str(a.id) && !!a.id && str(a.label) && strOrNull(a.callTime) && strOrNull(a.callLocation) && strOrNull(a.releaseTime) && num(a.callVersion)
  && (a.response === null || a.response === "accepted" || a.response === "declined") && numOrNull(a.issuedVersion) && numOrNull(a.acknowledgedVersion) && (a.invitedAt === null || str(a.invitedAt));
const goodAppearance = (p: unknown): p is MyAppearance => obj(p) && str(p.assignmentId) && !!p.assignmentId && str(p.cueTitle) && strOrNull(p.showLabel) && strOrNull(p.start) && strOrNull(p.stage) && strOrNull(p.mic) && strOrNull(p.escort)
  && strOrNull(p.holding) && strOrNull(p.transition) && strOrNull(p.directions) && strOrNull(p.scriptVersion) && (p.media === null || (obj(p.media) && str(p.media.name) && num(p.media.version) && typeof p.media.approved === "boolean"))
  && strings(p.stepsDone) && Array.isArray(p.stepsNotCurrent) && p.stepsNotCurrent.every((x) => obj(x) && str(x.stage) && str(x.state) && strOrNull(x.why));
const goodEssential = (e: unknown) => obj(e) && str(e.key) && str(e.body) && (e.audience === "crew" || e.audience === "all") && strOrNull(e.assetId) && num(e.version) && str(e.updatedAt) && strOrNull(e.updatedByName)
  && (e.asset === null || e.asset === undefined || (obj(e.asset) && str(e.asset.name) && num(e.asset.version) && strOrNull(e.asset.url)));

/**
 * The personal-call answer, validated. `null` + a reason when it is not something this page can draw or keep: a missing array is NOT "no calls", and an answer for another
 * account is never accepted. `{ off: true }` is the server saying calls are not set up here.
 */
export function parseMe(j: unknown, expectedUser: string | null): { off: true } | { off: false; data: MeData } | { error: string } {
  if (!obj(j) || j.ok !== true) return { error: "The answer wasn't in a form this page can use." };
  if (j.enabled === false) return { off: true };
  if (j.enabled !== true) return { error: "The answer didn't say whether calls are set up." };
  if (!str(j.userId) || !j.userId || (expectedUser !== null && j.userId !== expectedUser)) return { error: "The answer was not for the account that is signed in." };
  if (!str(j.serverNow) || Number.isNaN(Date.parse(j.serverNow))) return { error: "The answer had no usable server time." };
  if (typeof j.linked !== "boolean" || !numOrNull(j.planVersion === undefined ? null : j.planVersion)) return { error: "The answer was incomplete." };
  if (!Array.isArray(j.calls) || !j.calls.every(goodCall) || !Array.isArray(j.assignments) || !j.assignments.every(goodAssignment) || !Array.isArray(j.appearances) || !j.appearances.every(goodAppearance) || !Array.isArray(j.essentials) || !j.essentials.every(goodEssential)) return { error: "The answer was incomplete or had unexpected content." };
  if (!(j.next === null || goodCall(j.next))) return { error: "The next call in the answer was unusable." };
  const assignments = j.assignments as Assignment[];
  for (const c of [...(j.next ? [j.next as NextCall] : []), ...(j.calls as NextCall[])]) if (!assignments.some((a) => a.id === c.assignmentId)) return { error: "A call in the answer had no matching assignment." };
  if (j.callChanges !== undefined && !(obj(j.callChanges) && Object.values(j.callChanges).every((c) => obj(c) && str(c.sentence) && typeof c.reackRequired === "boolean" && strings(c.changes)))) return { error: "The list of changes was unusable." };
  return { off: false, data: { ...(j as unknown as MeData), planVersion: (j.planVersion as number | null | undefined) ?? null } };
}

export interface BriefingDelta { summary: string; items: { name: string; text: string; action: string | null }[] }
/** The nested personal briefing read: a bad body is a failed read, never "nothing changed". */
export function parseBriefing(j: unknown): BriefingDelta | null {
  if (!obj(j) || j.ok !== true || !str(j.summary)) return null;
  const items = j.items === undefined ? [] : j.items;
  if (!Array.isArray(items) || !items.every((i) => obj(i) && str(i.name) && str(i.text) && strOrAbsent(i.action))) return null;
  return { summary: j.summary, items: (items as { name: string; text: string; action?: string | null }[]).map((i) => ({ name: i.name, text: i.text, action: i.action ?? null })) };
}
