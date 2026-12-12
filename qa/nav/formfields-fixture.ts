// The in-page world for the Form fields harness (Settings 05). A small stateful MODEL of the event row and of the event route's contract for form_config (the real contract rules from lib/domain/form-contract, the baseline
// compare-and-set, server-assigned version and revision) with a switch for every failure the panel must survive. It proves how the REAL Settings page, hook, panel, preview and cue form behave against those answers; it is
// not the database and not the real route (the route tests and the isolated-stack scripts exercise those).
import "./fixture";
export * from "./fixture";
import { DEFAULT_CONFIG, type FormFieldConfig } from "@/lib/form-config";
import { validateFields, legacySelectKeys } from "@/lib/domain/form-contract";
import { diffDefinitions, nextVersion } from "@/lib/domain/form-definition";

const w = window as unknown as Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const cfg = w.__cfg as Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const J = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const clone = <T,>(x: T): T => JSON.parse(JSON.stringify(x));
let rev = 0;
const mk = (fields: FormFieldConfig[], version: number | undefined, revision: string | null | undefined = `rev-${++rev}`) => ({ eventName: "Spring Gala", fields, ...(version === undefined ? {} : { definitionVersion: version }), ...(revision === null || revision === undefined ? {} : { definitionRevision: revision }) });
const row: Record<string, any> = { id: "event-1", name: "Spring Gala", event_date: "2026-11-20", venue: "Main Hall", timezone: "America/Phoenix", time_format: "12h", form_config: null }; // eslint-disable-line @typescript-eslint/no-explicit-any
if (cfg.seeded) row.form_config = mk(clone(DEFAULT_CONFIG), cfg.seeded === "legacy" ? undefined : 2, cfg.seeded === "legacy" ? null : undefined);
if (cfg.stored !== undefined && typeof cfg.stored === "object" && cfg.stored && "form_config" in cfg.stored) row.form_config = cfg.stored.form_config;
const posts: { body: any; status: number }[] = []; // eslint-disable-line @typescript-eslint/no-explicit-any
const requests: { method: string; url: string }[] = [];
const held: (() => void)[] = [];
let heldGets: ((r: Response) => void)[] = [];
let gets = 0;
let armed: string | null = null;
let armedDone: (() => void) | null = null;

const inner = window.fetch;
window.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = String(input);
  const method = (init?.method ?? "GET").toUpperCase();
  requests.push({ method, url });
  if (url.split("?")[0] === "/api/sessions") return J(200, { ok: true, sessions: [] });
  if (url.split("?")[0] !== "/api/events/event-1") return inner(input, init);
  if (method === "GET" && armed) { // R1: hold exactly the NEXT form read (the read-only Check's) and answer it later, whatever has happened since
    const kind = armed; armed = null;
    return new Promise<Response>((r) => { armedDone = () => r(kind === "403" ? J(403, { ok: false }) : kind === "404" ? J(404, { ok: false }) : kind === "500" ? J(500, { ok: false }) : kind === "malformed" ? new Response("<html>bad</html>", { status: 200 }) : J(200, { ok: true, event: clone(row) })); });
  }
  if (method === "GET") {
    gets++;
    const m = cfg.getMode as string | undefined;
    if (m === "error") return J(500, { ok: false });
    if (m === "denied") return J(403, { ok: false });
    if (m === "unauth") return J(401, { ok: false });
    if (m === "missing") return J(404, { ok: false });
    if (m === "malformed") return new Response("<html>bad gateway</html>", { status: 200 });
    if (m === "wrong-id") return J(200, { ok: true, event: { ...row, id: "event-9" } });
    if (m === "no-event") return J(200, { ok: true });
    if (m === "no-config") { const { form_config, ...r } = row; void form_config; return J(200, { ok: true, event: r }); }
    if (m === "hang") return new Promise<Response>(() => {});
    if (m === "hold") return new Promise<Response>((r) => heldGets.push(r));
    if (m === "invalid") return J(200, { ok: true, event: { ...row, form_config: { eventName: "Spring Gala", fields: [{ key: "unpersistedField", label: "Invisible", type: "text", required: true, group: "Basics" }], definitionVersion: 4, definitionRevision: "bad-rev" } } });
    return J(200, { ok: true, event: clone(row) });
  }
  if (method === "PATCH") {
    const body = JSON.parse(String(init?.body));
    const m = cfg.patchMode as string | undefined;
    if (!("form_config" in body)) return J(200, { ok: true, event: clone(row) }); // other sections' writes: not modelled here
    const x = body.expected_form as { custom?: boolean; revision?: string | null } | undefined;
    const stored = row.form_config as ReturnType<typeof mk> | null;
    const log = (status: number) => posts.push({ body, status });
    if (m === "server500") { log(500); return J(500, { ok: false, error: "boom" }); }
    if (m === "denied403") { log(403); return J(403, { ok: false, error: "Only the owner can do that." }); }
    if (m === "hang") { log(0); return new Promise<Response>(() => {}); }
    if (!x) { log(400); return J(400, { ok: false, error: "Say which version of the fields this change was made from." }); }
    const matches = stored === null ? x.custom === false : x.custom === true && ((stored.definitionRevision as string | undefined) ?? null) === x.revision;
    if (!matches) { log(409); return J(409, { ok: false, code: "form_conflict", error: "The form fields were changed somewhere else since you opened them. Nothing was saved." }); }
    if (body.form_config !== null) {
      const problems = validateFields(body.form_config.fields, { legacySelects: legacySelectKeys(stored) });
      if (problems.length) { log(400); return J(400, { ok: false, error: "Invalid form_config", errors: { fieldErrors: { fields: problems.map((p) => p.message) } } }); }
    }
    const apply = () => {
      if (body.form_config === null) row.form_config = null;
      else {
        const f = body.form_config.fields as FormFieldConfig[];
        const v = nextVersion(stored?.definitionVersion, diffDefinitions(stored?.fields ?? null, f), !!stored);
        row.form_config = mk(f.map((x) => ({ ...x, label: x.label.trim() })), v);
      }
    };
    const answerOk = () => J(200, { ok: true, event: clone(row) });
    if (m === "lost-unapplied") { log(0); throw new TypeError("network lost before the server saw it"); }
    if (m === "lost") { apply(); log(200); throw new TypeError("network lost after commit"); }
    if (m === "corrupt") { apply(); log(200); return new Response("<html>bad gateway body</html>", { status: 200 }); }
    if (m === "null-answer") { apply(); log(200); return J(200, { ok: true, event: { ...clone(row), form_config: null } }); } // a custom save answered as if it were the standard fields
    if (m === "ok-only") { apply(); log(200); return J(200, { ok: true }); }
    if (m === "reset-answer-custom") { apply(); log(200); return J(200, { ok: true, event: { ...clone(row), form_config: mk(clone(DEFAULT_CONFIG), 9) } }); }
    if (m === "other-content") { apply(); log(200); return J(200, { ok: true, event: { ...clone(row), form_config: mk(clone(DEFAULT_CONFIG).map((f, i) => (i === 0 ? { ...f, label: "Someone else's label" } : f)), (row.form_config?.definitionVersion ?? 1)) } }); }
    if (m === "wrong-version") { apply(); log(200); return J(200, { ok: true, event: { ...clone(row), form_config: { ...clone(row.form_config), definitionVersion: 77 } } }); }
    if (m === "wrong-event") { apply(); log(200); return J(200, { ok: true, event: { ...clone(row), id: "event-9" } }); }
    if (m === "hold") { apply(); log(200); return new Promise<Response>((r) => held.push(() => r(answerOk()))); }
    apply(); log(200);
    return answerOk();
  }
  return inner(input, init);
}) as typeof fetch;

w.__ff = {
  posts: () => posts, gets: () => gets, requests: () => requests, row: () => clone(row),
  mode: (k: string, v: unknown) => { cfg[k] = v; },
  /** Another owner saves a new definition (not through this page). */
  external: (label: string) => { const f = clone((row.form_config?.fields ?? DEFAULT_CONFIG) as FormFieldConfig[]); f[0].label = label; row.form_config = mk(f, (row.form_config?.definitionVersion ?? 0) + 1); },
  externalReset: () => { row.form_config = null; },
  release: () => held.splice(0).forEach((r) => r()),
  held: () => held.length,
  releaseGets: () => { const hs = heldGets; heldGets = []; hs.forEach((r) => r(J(200, { ok: true, event: clone(row) }))); },
  heldGets: () => heldGets.length,
  arm: (kind: string) => { armed = kind; },
  releaseArmed: () => armedDone?.(),
};
