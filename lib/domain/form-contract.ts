// Settings 05, Form fields: the strict contract for a cue-form DEFINITION (what may be stored, what a read must prove, what a save answer must prove). Pure.
//
// Why it exists. The cue form (ProgramForm) renders a fixed set of EXISTING cue fields: each key below is a real column of a cue with real storage and a real renderer. A definition customises those
// fields (label, group, department, required); it is not a form builder. So a definition may only name a key from this catalog, with that key's own type, and nothing may be accepted that the cue would
// silently drop.
import { ALWAYS_REQUIRED_KEYS, DEFAULT_CONFIG, REFERENCE_KEYS, type EventFormConfig, type FormFieldConfig, type FormFieldType } from "@/lib/form-config";
import { DEPARTMENT_IDS } from "@/lib/domain/department-lens";
import { diffDefinitions, nextVersion } from "@/lib/domain/form-definition";

export const GROUPS = ["Basics", "Presenter", "Timing", "Production", "Remarks"] as const;
export const LABEL_MAX = 60;
export const FIELDS_MAX = DEFAULT_CONFIG.length;
const TYPES: readonly FormFieldType[] = ["text", "textarea", "number", "select", "checkbox", "color-swatch", "duration", "reference"];

interface CatalogEntry { type: FormFieldType; options: readonly string[] | null }
/** Every cue field the form can store and show, with its own type and (for choices) its own option values. */
export const CATALOG: Readonly<Record<string, CatalogEntry>> = Object.freeze(
  Object.fromEntries(DEFAULT_CONFIG.map((f) => [f.key, { type: f.type, options: f.type === "select" ? (f.options ?? []).map((o) => o.value) : null }])),
);
export const CATALOG_KEYS: readonly string[] = DEFAULT_CONFIG.map((f) => f.key);

export interface Problem { key: string | null; message: string }
const ALLOWED_PROPS = new Set(["key", "label", "type", "referenceTo", "required", "options", "visibleIf", "group", "departmentId"]);
const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

/**
 * Validate a list of field definitions. `legacySelects` names reference keys that an EARLIER stored definition kept as a plain choice list: the cue form shows the same event-owned list for those keys either way,
 * so such a definition stays readable and re-savable unchanged instead of being silently rewritten.
 */
export function validateFields(input: unknown, opts: { legacySelects?: ReadonlySet<string> } = {}): Problem[] {
  const out: Problem[] = [];
  if (!Array.isArray(input)) return [{ key: null, message: "The fields must be a list." }];
  if (input.length < 1) return [{ key: null, message: "The form needs at least its essential fields." }];
  if (input.length > FIELDS_MAX) out.push({ key: null, message: `A definition can hold at most ${FIELDS_MAX} fields.` });
  const seen = new Set<string>();
  const byKey = new Map<string, Record<string, unknown>>();
  input.forEach((raw, i) => {
    if (!isObj(raw)) { out.push({ key: null, message: `Field ${i + 1} is not a field definition.` }); return; }
    const key = typeof raw.key === "string" ? raw.key : null;
    if (!key) { out.push({ key: null, message: `Field ${i + 1} has no key.` }); return; }
    const extra = Object.keys(raw).filter((k) => !ALLOWED_PROPS.has(k));
    if (extra.length) out.push({ key, message: `That field carries a setting the cue form does not support (${extra.slice(0, 3).join(", ")}).` });
    const cat = CATALOG[key];
    if (!cat) { out.push({ key, message: `“${key.slice(0, 40)}” is not a cue field the cue form can store, so it cannot be part of a definition.` }); return; }
    if (seen.has(key)) { out.push({ key, message: `The ${key} field appears more than once.` }); return; }
    seen.add(key);
    byKey.set(key, raw);
    if (typeof raw.label !== "string" || raw.label.trim() === "") out.push({ key, message: "Every field needs a label." });
    else if ([...raw.label.trim()].length > LABEL_MAX) out.push({ key, message: `Keep a label to ${LABEL_MAX} characters or fewer.` });
    const legacy = raw.type === "select" && REFERENCE_KEYS[key] !== undefined && !!opts.legacySelects?.has(key);
    if (typeof raw.type !== "string" || !TYPES.includes(raw.type as FormFieldType)) out.push({ key, message: "That field has an unknown type." });
    else if (raw.type !== cat.type && !legacy) out.push({ key, message: `The ${key} field is a ${cat.type} field; its type cannot be changed.` });
    if (cat.type === "reference") {
      if (raw.type === "reference" && raw.referenceTo !== REFERENCE_KEYS[key]) out.push({ key, message: "A reference field must point at this event's own show, section or auditorium, on the field that holds it." });
      if (legacy && raw.referenceTo !== undefined && raw.referenceTo !== REFERENCE_KEYS[key]) out.push({ key, message: "A reference field must point at this event's own show, section or auditorium, on the field that holds it." });
    } else if (raw.referenceTo !== undefined) out.push({ key, message: "Only a reference field names what it points at." });
    if (typeof raw.required !== "boolean") out.push({ key, message: "A field says whether it is required." });
    else if (ALWAYS_REQUIRED_KEYS.has(key) && raw.required !== true) out.push({ key, message: "That field is always required: a cue cannot be saved without it." });
    if (typeof raw.group !== "string" || !(GROUPS as readonly string[]).includes(raw.group)) out.push({ key, message: "That field has an unknown group." });
    if (raw.departmentId !== undefined && !(DEPARTMENT_IDS as readonly string[]).includes(String(raw.departmentId))) out.push({ key, message: "That field has an unknown department." });
    if (cat.type === "select") {
      const opts2 = raw.options;
      if (!Array.isArray(opts2) || opts2.length === 0) out.push({ key, message: "A choice field keeps its choices." });
      else {
        const values = new Set<string>();
        for (const o of opts2) {
          if (!isObj(o) || typeof o.value !== "string" || typeof o.label !== "string" || !o.label.trim() || [...o.label.trim()].length > LABEL_MAX) { out.push({ key, message: "Each choice needs a value and a label." }); break; }
          if (values.has(o.value)) { out.push({ key, message: "A choice appears twice." }); break; }
          values.add(o.value);
        }
        const want = new Set(cat.options ?? []);
        if (values.size === opts2.length && (values.size !== want.size || [...values].some((v) => !want.has(v)))) out.push({ key, message: "A choice field keeps exactly the choices the cue stores; only their labels may change." });
      }
    } else if (raw.options !== undefined && !legacy) out.push({ key, message: "Only a choice field has choices." });
    if (raw.visibleIf !== undefined) {
      const v = raw.visibleIf;
      if (!isObj(v) || typeof v.field !== "string" || typeof v.equals !== "string" || v.equals === "" || v.equals.length > 100) out.push({ key, message: "That field's visibility rule is not supported." });
    }
  });
  // Rules that need the whole list.
  for (const core of ALWAYS_REQUIRED_KEYS) if (!seen.has(core)) out.push({ key: core, message: `The ${core} field is essential and must stay in the form.` });
  for (const [key, raw] of byKey) {
    const v = raw.visibleIf;
    if (!isObj(v) || typeof v.field !== "string" || typeof v.equals !== "string") continue;
    const target = byKey.get(v.field);
    const targetCat = CATALOG[v.field];
    if (ALWAYS_REQUIRED_KEYS.has(key)) out.push({ key, message: "An essential field is always shown, so it cannot have a visibility rule." });
    else if (v.field === key || !target || !targetCat) out.push({ key, message: "That field's visibility rule points at a field that is not in this form." });
    else if (!(targetCat.type === "text" || (targetCat.type === "select" && targetCat.options))) out.push({ key, message: "A visibility rule can only depend on a text or choice field." });
    else if (targetCat.type === "select" && !(targetCat.options ?? []).includes(v.equals)) out.push({ key, message: "That field's visibility rule compares with a choice the other field does not have." });
  }
  return out;
}

/** The reference keys an earlier stored definition kept as plain choice lists (legacy, still readable). */
export function legacySelectKeys(stored: unknown): Set<string> {
  const out = new Set<string>();
  if (isObj(stored) && Array.isArray(stored.fields)) for (const f of stored.fields) if (isObj(f) && f.type === "select" && typeof f.key === "string" && REFERENCE_KEYS[f.key] !== undefined) out.add(f.key);
  return out;
}

export interface StoredDefinition { eventName: string; fields: FormFieldConfig[]; version: number | null; revision: string | null; legacy: string[] }
export type DefinitionParse = { ok: true; def: StoredDefinition } | { ok: false; problems: Problem[] };

/** A STORED (server-read) definition: every field validated, the version a whole number, the revision text. Anything else is not usable, never a default. */
export function parseStoredDefinition(raw: unknown): DefinitionParse {
  if (!isObj(raw)) return { ok: false, problems: [{ key: null, message: "The stored definition is not an object." }] };
  const problems: Problem[] = [];
  if (typeof raw.eventName !== "string" || raw.eventName.trim() === "") problems.push({ key: null, message: "The stored definition has no event name." });
  const legacy = legacySelectKeys(raw);
  problems.push(...validateFields(raw.fields, { legacySelects: legacy }));
  if (raw.definitionVersion !== undefined && !(Number.isInteger(raw.definitionVersion) && (raw.definitionVersion as number) >= 1)) problems.push({ key: null, message: "The stored definition has an invalid version." });
  if (raw.definitionRevision !== undefined && !(typeof raw.definitionRevision === "string" && raw.definitionRevision !== "")) problems.push({ key: null, message: "The stored definition has an invalid revision." });
  if (problems.length) return { ok: false, problems };
  return { ok: true, def: { eventName: (raw.eventName as string), fields: (raw.fields as FormFieldConfig[]).map(clone), version: (raw.definitionVersion as number | undefined) ?? null, revision: (raw.definitionRevision as string | undefined) ?? null, legacy: [...legacy] } };
}
const clone = (f: FormFieldConfig): FormFieldConfig => JSON.parse(JSON.stringify(f));

/** What a read of THIS event's row proved about its form fields. Only an explicit, present null is "the standard fields"; absence is not. */
export type FormRead =
  | { kind: "standard"; eventName: string }
  | { kind: "custom"; def: StoredDefinition }
  | { kind: "invalid"; eventName: string; problems: Problem[]; revision: string | null }
  | { kind: "incomplete"; reason: string };

export function parseFormRead(body: unknown, eventId: string): FormRead {
  if (!isObj(body) || body.ok !== true) return { kind: "incomplete", reason: "The server's answer was not a successful event read." };
  const ev = body.event;
  if (!isObj(ev)) return { kind: "incomplete", reason: "The answer did not contain an event." };
  if (ev.id !== eventId) return { kind: "incomplete", reason: "The answer was not about this event." };
  if (typeof ev.name !== "string" || ev.name.trim() === "") return { kind: "incomplete", reason: "The answer did not name the event." };
  if (!("form_config" in ev) || ev.form_config === undefined) return { kind: "incomplete", reason: "The answer did not say what the form fields are. That is not the same as the standard fields." };
  if (ev.form_config === null) return { kind: "standard", eventName: ev.name };
  const p = parseStoredDefinition(ev.form_config);
  if (p.ok) return { kind: "custom", def: p.def };
  const rev = (ev.form_config as Record<string, unknown>).definitionRevision;
  return { kind: "invalid", eventName: ev.name, problems: p.problems, revision: typeof rev === "string" && rev !== "" ? rev : null };
}

// ---- save answers ----

const canonField = (f: FormFieldConfig) => JSON.stringify({ key: f.key, label: f.label.trim(), type: f.type, required: f.required, group: f.group, departmentId: f.departmentId ?? null, referenceTo: f.referenceTo ?? null, options: (f.options ?? []).map((o) => [o.value, o.label]), visibleIf: f.visibleIf ? [f.visibleIf.field, f.visibleIf.equals] : null });
export const sameFields = (a: readonly FormFieldConfig[], b: readonly FormFieldConfig[]) => a.length === b.length && a.every((f, i) => canonField(f) === canonField(b[i]));

export interface Baseline { kind: "standard" | "custom"; eventName: string; fields: FormFieldConfig[]; version: number | null; revision: string | null }
/** The wire form of the baseline the server compares against. */
export const baselineWire = (b: Baseline): { custom: false } | { custom: true; revision: string | null } => (b.kind === "standard" ? { custom: false } : { custom: true, revision: b.revision });

/** The row a confirmed answer carries, read as a baseline. */
export function baselineOf(read: FormRead): Baseline | null {
  if (read.kind === "standard") return { kind: "standard", eventName: read.eventName, fields: DEFAULT_CONFIG.map(clone), version: null, revision: null };
  if (read.kind === "custom") return { kind: "custom", eventName: read.def.eventName, fields: read.def.fields, version: read.def.version, revision: read.def.revision };
  return null;
}

/** Does this 2xx body prove THIS event now holds exactly the requested custom definition, as the next version, with a new revision? Anything less is not a confirmation. */
export function ackSaveCustom(json: unknown, eventId: string, sent: { eventName: string; fields: FormFieldConfig[] }, from: Baseline): { ok: true; baseline: Baseline } | { ok: false } {
  const r = parseFormRead(json, eventId);
  if (r.kind !== "custom") return { ok: false };
  const d = r.def;
  if (d.eventName !== sent.eventName || !sameFields(d.fields, sent.fields)) return { ok: false };
  const expected = nextVersion(from.version, diffDefinitions(from.kind === "standard" ? null : from.fields, sent.fields), from.kind === "custom");
  if (d.version !== expected) return { ok: false };
  if (!d.revision || d.revision === from.revision) return { ok: false };
  return { ok: true, baseline: baselineOf(r)! };
}

/** Does this 2xx body prove THIS event is back on the standard fields (an explicit, present null)? */
export function ackReset(json: unknown, eventId: string): { ok: true; baseline: Baseline } | { ok: false } {
  const r = parseFormRead(json, eventId);
  return r.kind === "standard" ? { ok: true, baseline: baselineOf(r)! } : { ok: false };
}

// ---- plain-language changes ----

export interface FieldChange { key: string; heading: string; lines: string[] }
const GROUP_NOTE = (g: string) => g;
const DEPT = (d: string | undefined) => (d ? d[0].toUpperCase() + d.slice(1) : "none");
/** The edits between a baseline and a draft, per field, in words (never property names). */
export function changesBetween(base: readonly FormFieldConfig[], draft: readonly FormFieldConfig[], headingOf: (f: FormFieldConfig) => string): FieldChange[] {
  const b = new Map(base.map((f) => [f.key, f]));
  const out: FieldChange[] = [];
  for (const f of draft) {
    const o = b.get(f.key);
    if (!o) continue;
    const lines: string[] = [];
    if (o.label.trim() !== f.label.trim()) lines.push(`Label: “${o.label}” becomes “${f.label.trim()}”.`);
    if (o.group !== f.group) lines.push(`Group: ${GROUP_NOTE(o.group)} becomes ${GROUP_NOTE(f.group)}.`);
    if ((o.departmentId ?? null) !== (f.departmentId ?? null)) lines.push(`Department note: ${DEPT(o.departmentId)} becomes ${DEPT(f.departmentId)}.`);
    if (o.required !== f.required) lines.push(f.required ? "Becomes required." : "Is no longer required.");
    if (lines.length) out.push({ key: f.key, heading: headingOf(f), lines });
  }
  return out;
}

/** Fields that share a display label (after trimming, case-insensitive): confusing to the people filling the form, though each keeps its own identity. */
export function duplicateLabels(fields: readonly FormFieldConfig[]): Map<string, string[]> {
  const by = new Map<string, string[]>();
  for (const f of fields) {
    const k = f.label.trim().toLowerCase();
    if (!k) continue;
    by.set(k, [...(by.get(k) ?? []), f.key]);
  }
  return new Map([...by].filter(([, keys]) => keys.length > 1));
}

export type { EventFormConfig };
