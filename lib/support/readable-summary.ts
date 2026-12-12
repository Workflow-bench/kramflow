// A readable view of ONE captured support bundle (Settings 01 addendum). The same bundle is the source of the on-screen summary, the copied text, the downloaded text file and the technical
// JSON, so they can never describe different moments. Pure: it reads the bundle only, sends nothing, and never throws on a missing or odd value (it says "Not available" instead).
// It adds no new data: every value here is already in the redacted bundle, and nothing is invented (no guessed version, no "healthy" verdict).
import type { DiagnosticsBundle } from "@/lib/support/diagnostics";

export interface SummaryRow { label: string; value: string }
export interface ReadableSummary {
  rows: SummaryRow[];
  /** Up to the 5 most recent recorded actions, newest last, in words. */
  actions: string[];
  /** Why the snapshot is a snapshot. */
  snapshotNote: string;
  /** What the internet line does and does not mean. */
  connectionNote: string;
  text: string;
}

export const NA = "Not available";
export const SNAPSHOT_NOTE = "A snapshot captured when you pressed Preview or Refresh. It does not update by itself.";
export const CONNECTION_NOTE = "Internet status is only what this browser reports. It does not prove that the app server or the live show is current.";

const asObj = (v: unknown): Record<string, unknown> => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
const str = (v: unknown): string | null => (typeof v === "string" && v.trim() ? v.trim() : null);

/** "10 Nov 2026, 7:38:10 PM MST" in this browser's time zone, with the zone named; if the runtime cannot format it, the UTC time is stated instead. */
export function formatCaptured(iso: unknown, opts: { locale?: string; timeZone?: string } = {}): string {
  const s = str(iso);
  if (!s) return NA;
  const d = new Date(s);
  if (Number.isNaN(d.getTime())) return NA;
  try {
    return new Intl.DateTimeFormat(opts.locale, { year: "numeric", month: "short", day: "numeric", hour: "numeric", minute: "2-digit", second: "2-digit", timeZoneName: "short", ...(opts.timeZone ? { timeZone: opts.timeZone } : {}) }).format(d);
  } catch {
    return `${d.toISOString().replace("T", " ").replace(/\.\d+Z$/, "")} UTC`;
  }
}

export function connectionLine(c: unknown): string {
  return c === "connected" ? "Connected when captured" : c === "reconnecting" ? "Reconnecting when captured" : c === "offline" ? "Not connected when captured" : NA;
}

export function internetLine(online: unknown): string {
  return online === true ? "This browser reports it is online" : online === false ? "This browser reports it is offline" : NA;
}

/** Browser clock minus server clock (positive = browser ahead), the convention the bundle already uses. */
export function clockLine(clock: Record<string, unknown>): string {
  const health = clock.health;
  const off = typeof clock.offsetMs === "number" && Number.isFinite(clock.offsetMs) ? clock.offsetMs : null;
  if (health === "unsynchronized") return "Not synchronized. No server time reading yet, so this device's own clock was in use";
  if (health === "uncertain") return "Uncertain. The last reading may be wrong (for example after the device slept), so no difference is given";
  if (health === "stale") return "Old. The last server time reading was a while ago, so no difference is given";
  if (health !== "synced") return off === null ? NA : "Not known whether the last reading was current, so no difference is given";
  if (off === null) return "Synchronized when captured. The difference from the server was not available";
  const secs = Math.abs(off) / 1000;
  if (secs < 0.005) return "Synchronized when captured. About the same as the server (within about 0.01 seconds)";
  const n = secs >= 10 ? secs.toFixed(1) : secs.toFixed(2);
  return `Synchronized when captured. This browser was about ${n} seconds ${off < 0 ? "behind" : "ahead of"} the server (an estimate)`;
}

const OUTCOME: Record<string, string> = { confirmed: "confirmed", rejected: "refused by the server", unknown: "outcome not known", pending: "still waiting" };

export function readableSummary(bundle: DiagnosticsBundle, opts: { locale?: string; timeZone?: string } = {}): ReadableSummary {
  const client = asObj(bundle?.client);
  const clock = asObj(bundle?.clock);
  const recent = Array.isArray(bundle?.recent) ? bundle.recent.filter((r) => r && typeof r === "object") : [];
  const count = (o: string) => recent.filter((r) => r.outcome === o).length;
  const parts = (["confirmed", "rejected", "unknown", "pending"] as const).filter((o) => count(o) > 0).map((o) => `${count(o)} ${OUTCOME[o]}`);
  const actionsRow = recent.length === 0 ? "No actions recorded in this tab" : `${recent.length} recorded in this tab (${parts.join(", ")})`;
  const actions = recent.slice(-5).map((r) => `${str(r.kind) ?? "action"}: ${OUTCOME[String(r.outcome)] ?? NA}`);
  const rows: SummaryRow[] = [
    { label: "Reference", value: str(bundle?.reference) ?? NA },
    { label: "Captured at", value: formatCaptured(bundle?.generatedAt, opts) },
    { label: "Connection to the show", value: connectionLine(bundle?.connection) },
    { label: "Internet status reported by this browser", value: internetLine(client.online) },
    { label: "Clock synchronization", value: clockLine(clock) },
    { label: "App version", value: str(client.build) ?? NA },
    { label: "Recent actions", value: actionsRow },
  ];
  const notIncluded = Array.isArray(bundle?.notIncluded) ? bundle.notIncluded.filter((x) => typeof x === "string") : [];
  const lines = [
    "Kramflow support summary",
    SNAPSHOT_NOTE,
    "",
    ...rows.map((r) => `${r.label}: ${r.value}`),
    ...actions.map((a) => `  - ${a}`),
    "",
    CONNECTION_NOTE,
    ...(notIncluded.length ? [`Not included: ${notIncluded.join("; ")}.`] : []),
    "Made on this device. Nothing was sent anywhere.",
  ];
  return { rows, actions, snapshotNote: SNAPSHOT_NOTE, connectionNote: CONNECTION_NOTE, text: lines.join("\n") };
}
