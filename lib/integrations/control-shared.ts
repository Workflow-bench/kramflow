// Settings 08: the PURE, client-safe part of the device-control domain: the allowed commands, the intent shape, limits, the status judgement and whole-request validation. No node-only imports, so the Settings page can use it in the browser.
// The server-only parts (hashing and generating pairing codes, the adapter harness) stay in control.ts, which re-exports everything here.
/** The only live actions an external surface may be mapped to. Anything that clobbers state (jump, reset, finish) is not on this list. */
export const CONTROL_ACTIONS = ["next", "hold", "resume", "start"] as const;
export type ControlAction = (typeof CONTROL_ACTIONS)[number];

export interface Arming { id: string; runId: string; issueVersion: number; commands: ControlAction[]; armedBy: string; armedAtMs: number; expiresAtMs: number; disarmedAtMs: number | null }
export const MAX_ARM_MINUTES = 120;
/** What a reader may say about a stored intent. `armed: null` means UNKNOWN (the running show could not be read): never "armed", never "the run changed". */
export function armingStatus(a: Arming | null, now: { runKnown: boolean; runId: string | null; issueVersion: number | null; nowMs: number }): { armed: boolean | null; why: string } {
  if (!a) return { armed: false, why: "Not armed." };
  if (a.disarmedAtMs !== null) return { armed: false, why: "Disarmed." };
  if (now.nowMs >= a.expiresAtMs) return { armed: false, why: "The arming expired. Arm again." };
  if (!now.runKnown) return { armed: null, why: "The running show couldn't be read, so it isn't known whether this intent still applies." };
  if (now.runId !== a.runId) return { armed: false, why: "The run changed since it was armed. Arm again." };
  if (now.issueVersion !== a.issueVersion) return { armed: false, why: "The issued version changed since it was armed. Arm again." };
  return { armed: true, why: "Armed." };
}
/** An Arm request, checked WHOLE. Nothing is filtered, de-duplicated or coerced: an empty, duplicated or unsupported command, a non-integer duration or a malformed target is refused. */
export interface ArmRequest { attemptId: string; commands: ControlAction[]; minutes: number; expected: { showId: string; runId: string; issueVersion: number; epoch: number } }
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
export const isUuid = (v: unknown): v is string => typeof v === "string" && UUID.test(v);
export function validateArmRequest(b: Record<string, unknown> | null): { ok: true; value: ArmRequest } | { ok: false; error: string; field: string } {
  const bad = (field: string, error: string) => ({ ok: false as const, field, error });
  if (!b) return bad("body", "The request was not valid. Nothing was recorded.");
  if (!isUuid(b.attemptId)) return bad("attemptId", "The request needs a stable attempt id. Nothing was recorded.");
  const c = b.commands;
  if (!Array.isArray(c) || c.length < 1) return bad("commands", "Choose at least one command to arm.");
  if (c.some((x) => typeof x !== "string" || !(CONTROL_ACTIONS as readonly string[]).includes(x))) return bad("commands", `Only ${CONTROL_ACTIONS.join(", ")} can be armed.`);
  if (new Set(c).size !== c.length) return bad("commands", "Each command can be chosen once.");
  const m = b.minutes;
  if (typeof m !== "number" || !Number.isInteger(m) || m < 1 || m > MAX_ARM_MINUTES) return bad("minutes", `Arm for a whole number of minutes from 1 to ${MAX_ARM_MINUTES}.`);
  const e = b.expected as Record<string, unknown> | null | undefined;
  if (!e || typeof e !== "object" || typeof e.showId !== "string" || !e.showId.trim() || typeof e.runId !== "string" || !e.runId.trim() || typeof e.issueVersion !== "number" || !Number.isInteger(e.issueVersion) || e.issueVersion < 1 || typeof e.epoch !== "number" || !Number.isInteger(e.epoch) || e.epoch < 0) return bad("expected", "Say which show, run, issued version and control state you reviewed. Nothing was recorded.");
  return { ok: true, value: { attemptId: b.attemptId, commands: c as ControlAction[], minutes: m, expected: { showId: e.showId, runId: e.runId, issueVersion: e.issueVersion, epoch: e.epoch } } };
}
export const PAIR_LABEL_MAX = 60;
/** The whole submitted name, trimmed: 1 to 60 characters (code points), no control characters. Never truncated. */
export function validatePairLabel(v: unknown): { ok: true; value: string } | { ok: false; error: string } {
  if (typeof v !== "string") return { ok: false, error: `Name the adapter you are pairing (1 to ${PAIR_LABEL_MAX} characters).` };
  const t = v.trim();
  if (!t) return { ok: false, error: `Name the adapter you are pairing (1 to ${PAIR_LABEL_MAX} characters).` };
  if ([...t].length > PAIR_LABEL_MAX) return { ok: false, error: `Use at most ${PAIR_LABEL_MAX} characters. It was ${[...t].length}.` };
  if (/[\u0000-\u001f\u007f]/.test(t)) return { ok: false, error: "Remove line breaks and control characters." };
  return { ok: true, value: t };
}
export const PAIR_MINUTES = 10;
