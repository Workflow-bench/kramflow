// Versioned field definitions (KF-024). When an event's cue-form fields change, the definition gets the next version number and the change is described in words,
// so "what did the form look like when this cue was entered" has an answer. Pure.
import type { FormFieldConfig } from "@/lib/form-config";

export interface DefinitionDiff { added: string[]; removed: string[]; changed: { key: string; what: string[] }[] }
const comparable = (f: FormFieldConfig) => ({ label: f.label, type: f.type, required: f.required, group: f.group, departmentId: f.departmentId ?? null, options: (f.options ?? []).map((o) => `${o.value}=${o.label}`).join("|"), visibleIf: f.visibleIf ? `${f.visibleIf.field}=${f.visibleIf.equals}` : null });
export function diffDefinitions(before: readonly FormFieldConfig[] | null | undefined, after: readonly FormFieldConfig[]): DefinitionDiff {
  const b = new Map((before ?? []).map((f) => [f.key, f]));
  const a = new Map(after.map((f) => [f.key, f]));
  const out: DefinitionDiff = { added: [], removed: [], changed: [] };
  for (const [k, f] of a) {
    const o = b.get(k);
    if (!o) { out.added.push(k); continue; }
    const x = comparable(o), y = comparable(f);
    const what = (Object.keys(x) as (keyof typeof x)[]).filter((p) => x[p] !== y[p]).map((p) => `${p}: ${String(x[p] ?? "none")} → ${String(y[p] ?? "none")}`);
    if (what.length) out.changed.push({ key: k, what });
  }
  for (const k of b.keys()) if (!a.has(k)) out.removed.push(k);
  return out;
}
export const isChanged = (d: DefinitionDiff) => d.added.length + d.removed.length + d.changed.length > 0;
/** The next version: unchanged definitions keep their number; a first definition is version 1. */
export function nextVersion(current: number | null | undefined, d: DefinitionDiff, hadDefinition: boolean): number {
  const v = current && current > 0 ? current : hadDefinition ? 1 : 0;
  return isChanged(d) || v === 0 ? v + 1 : v;
}
export function describeDiff(d: DefinitionDiff): string {
  const parts = [d.added.length ? `added ${d.added.join(", ")}` : null, d.removed.length ? `removed ${d.removed.join(", ")}` : null, ...d.changed.map((c) => `${c.key} (${c.what.join("; ")})`)].filter(Boolean);
  return parts.length ? parts.join("; ") : "no field changes";
}
