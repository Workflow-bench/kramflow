// Safe, bounded views of copied records for the Connections page (Settings 06). Pure.
// Only fields the setup chose to copy are ever present in a snapshot; this still masks anything secret-looking and bounds every value, and only explicit http(s) links are passed on.
const SECRET_KEY = /(secret|token|password|passwd|authorization|api[-_]?key|credential|bearer)/i;
export const MASK = "••••";
export type SafeValue = string | number | boolean | null;
export function safeData(data: Record<string, unknown>, maxFields = 12): { fields: { name: string; value: SafeValue; masked: boolean }[]; omitted: number } {
  const entries = Object.entries(data);
  const fields = entries.slice(0, maxFields).map(([name, v]) => {
    const masked = SECRET_KEY.test(name);
    const value: SafeValue = masked ? MASK : typeof v === "string" ? (v.length > 200 ? `${v.slice(0, 200)}…` : v) : typeof v === "number" || typeof v === "boolean" || v === null ? v : null;
    return { name: name.slice(0, 60), value, masked };
  });
  return { fields, omitted: Math.max(0, entries.length - maxFields) };
}
/** A link is shown only when it is an explicit http(s) URL without credentials; anything else is dropped. */
export function safeLink(link: unknown): string | null {
  if (typeof link !== "string" || link.length > 500) return null;
  try { const u = new URL(link); return (u.protocol === "https:" || u.protocol === "http:") && !u.username && !u.password ? u.toString() : null; } catch { return null; }
}
