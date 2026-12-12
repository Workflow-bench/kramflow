// A synthetic /api/events/:id for the form-fields editor (R1 F4): a MODEL of the route's compare-and-set contract (not Postgres). Another tab's save, a held reply, a lost reply and an
// unreadable follow-up read can all be arranged, and the "server" counts what it really stored.
import { DEFAULT_CONFIG } from "@/lib/form-config";
type Row = Record<string, unknown>;
const w = window as unknown as Record<string, unknown>;
export const cfg = (w.__cfg ?? {}) as { seeded?: boolean };
export const EVENT = "11111111-1111-1111-1111-111111111111";
const J = (s: number, b: unknown) => new Response(JSON.stringify(b), { status: s, headers: { "content-type": "application/json" } });
let n = 0;
const mk = (fields: Row[], version: number) => ({ eventName: "Fixture Event", fields, definitionVersion: version, definitionRevision: `rev-${++n}` });
let stored: Row | null = cfg.seeded ? mk(structuredClone(DEFAULT_CONFIG) as unknown as Row[], 1) : null;
const mode = { hold: 0, lose: 0, failGet: false };
const held: (() => void)[] = [];
const log: { method: string; body: Row | null; status: number }[] = [];
window.fetch = (async (input: RequestInfo | URL, init: RequestInit = {}) => {
  const url = String(input);
  const method = (init.method ?? "GET").toUpperCase();
  if (!url.endsWith(`/api/events/${EVENT}`)) return J(404, { ok: false });
  if (method === "GET") return mode.failGet ? J(503, { ok: false }) : J(200, { ok: true, event: { id: EVENT, name: "Fixture Event", form_config: stored } });
  const body = JSON.parse(String(init.body)) as { form_config: Row | null; expected_form?: { custom?: boolean; revision?: string | null } };
  const x = body.expected_form;
  const matches = stored === null ? x?.custom === false : x?.custom === true && ((stored.definitionRevision as string) ?? null) === x.revision;
  if (!x) { log.push({ method, body, status: 400 }); return J(400, { ok: false }); }
  if (!matches) { log.push({ method, body, status: 409 }); return J(409, { ok: false, code: "form_conflict", error: "The form fields were changed somewhere else since you opened them. Nothing was saved." }); }
  stored = body.form_config === null ? null : mk((body.form_config.fields as Row[]), ((stored?.definitionVersion as number) ?? 0) + 1);
  log.push({ method, body, status: 200 });
  const answer = () => J(200, { ok: true, event: { id: EVENT, name: "Fixture Event", form_config: stored } });
  if (mode.hold > 0) { mode.hold--; await new Promise<void>((r) => held.push(r)); return answer(); }
  if (mode.lose > 0) { mode.lose--; throw new TypeError("Failed to fetch"); }
  return answer();
}) as typeof fetch;
w.__h = {
  mode, log: () => log, stored: () => stored, release: () => held.shift()?.(), held: () => held.length,
  /** Another tab of the same owner saves first. */
  external: (label: string) => { const f = structuredClone(((stored?.fields as Row[]) ?? (DEFAULT_CONFIG as unknown as Row[]))) as Row[]; f[0].label = label; stored = mk(f, ((stored?.definitionVersion as number) ?? 0) + 1); },
};
// The panel's preview reads this event's shows through the sessions store; the harness stubs it from here. Two shows (one with a section) so the pickers have real entries.
export const sessions = [{ id: "show-a", sheetName: "a", eventName: "E", dayLabel: "Day 1", sessionLabel: "Morning", partitions: [{ id: "sec-1", label: "Opening block", startTime: null }], items: [] }, { id: "show-b", sheetName: "b", eventName: "E", dayLabel: "Day 2", sessionLabel: "Evening", partitions: [], items: [] }] as unknown[];
export const supabaseStub = {};
