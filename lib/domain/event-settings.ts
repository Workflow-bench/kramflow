// Settings layers and optional event details (KF-023, 025, 026). Three layers, nearest wins: the EVENT's own choice, then the account owner's default, then the
// built-in. Every resolved value says which layer it came from, so an inherited setting is never mistaken for a deliberate one.
import { isValidTimezone } from "@/lib/domain/model";

export type Layer = "event" | "account" | "built-in";
export interface Resolved<T> { value: T; source: Layer }
export function resolveSetting<T>(eventValue: T | null | undefined, accountValue: T | null | undefined, builtIn: T): Resolved<T> {
  if (eventValue !== null && eventValue !== undefined && (eventValue as unknown) !== "") return { value: eventValue, source: "event" };
  if (accountValue !== null && accountValue !== undefined && (accountValue as unknown) !== "") return { value: accountValue, source: "account" };
  return { value: builtIn, source: "built-in" };
}
export const SOURCE_NOTE: Record<Layer, string> = { event: "Set for this event.", account: "Inherited from the account owner's default. Choose a value here to override it for this event only.", "built-in": "Built-in default." };

export interface AccountDefaults { timezone?: string | null; timeFormat?: "12h" | "24h" | null }
/** What an account may set as a default. `timezone` is inherited live by events that have none; `timeFormat` is copied into NEW events. Unknown keys are refused. */
export function validateAccountDefaults(input: unknown): { ok: true; value: AccountDefaults } | { ok: false; error: string } {
  if (!input || typeof input !== "object" || Array.isArray(input)) return { ok: false, error: "Send the defaults as an object." };
  const o = input as Record<string, unknown>;
  for (const k of Object.keys(o)) if (k !== "timezone" && k !== "timeFormat") return { ok: false, error: `“${k}” isn't a default that can be set.` };
  const out: AccountDefaults = {};
  if (o.timezone !== undefined) {
    if (o.timezone === null || o.timezone === "") out.timezone = null;
    else if (isValidTimezone(o.timezone)) out.timezone = o.timezone as string;
    else return { ok: false, error: "That isn't a known time zone." };
  }
  if (o.timeFormat !== undefined) {
    if (o.timeFormat === null) out.timeFormat = null;
    else if (o.timeFormat === "12h" || o.timeFormat === "24h") out.timeFormat = o.timeFormat;
    else return { ok: false, error: "Choose 12-hour or 24-hour times." };
  }
  return { ok: true, value: out };
}

export interface EventMetadata { clientRef?: string; labels?: string[]; brandColor?: string; locationDetail?: string; notes?: string }
const HEX = /^#[0-9a-fA-F]{6}$/;
/** Optional details after essential setup (KF-026). Everything is optional, bounded and plain text; the colour is a hex value, never CSS. */
export function validateMetadata(input: unknown): { ok: true; value: EventMetadata } | { ok: false; errors: Record<string, string> } {
  if (!input || typeof input !== "object" || Array.isArray(input)) return { ok: false, errors: { _: "Send the details as an object." } };
  const o = input as Record<string, unknown>;
  const errors: Record<string, string> = {};
  const out: EventMetadata = {};
  const str = (k: keyof EventMetadata, max: number) => {
    const v = o[k];
    if (v === undefined || v === null || v === "") return;
    if (typeof v !== "string" || v.length > max || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(v)) errors[k] = `Up to ${max} characters of plain text.`;
    else (out as Record<string, unknown>)[k] = v.trim();
  };
  for (const k of Object.keys(o)) if (!["clientRef", "labels", "brandColor", "locationDetail", "notes"].includes(k)) errors[k] = "Not a detail that can be kept.";
  str("clientRef", 80); str("locationDetail", 200); str("notes", 500);
  if (o.brandColor !== undefined && o.brandColor !== null && o.brandColor !== "") { if (typeof o.brandColor === "string" && HEX.test(o.brandColor)) out.brandColor = o.brandColor.toLowerCase(); else errors.brandColor = "Use a colour like #1a2b3c."; }
  if (o.labels !== undefined && o.labels !== null) {
    if (!Array.isArray(o.labels) || o.labels.length > 10 || o.labels.some((l) => typeof l !== "string" || !l.trim() || l.length > 30)) errors.labels = "Up to 10 labels of up to 30 characters.";
    else out.labels = [...new Set((o.labels as string[]).map((l) => l.trim()))];
  }
  return Object.keys(errors).length ? { ok: false, errors } : { ok: true, value: out };
}
