// Fleet supervision (KF-243, 244, 249): which displays need a person, and why, in plain words. Pure; no display is touched. A display that has not been heard from
// is "not heard from", never "fine". Thresholds are named constants so the screen can print them.
export const OFFLINE_ATTENTION_MS = 2 * 60_000; // offline this long needs a person
export const STALE_ATTENTION_MS = 30_000;

export interface FleetDisplay { id: string; name: string; type: string; room: string | null; profileId: string | null; lastSeenAt: string; appVersion?: string | null; retiredAt?: string | null; pendingCommand?: { type: string; issuedAt: string } | null; latencyMs?: number | null }
export type Attention = "unnamed" | "offline" | "stale" | "old-version" | "no-profile" | "retire-pending" | "retired";
export interface FleetRow { display: FleetDisplay; ageMs: number; attention: { kind: Attention; text: string }[] }

const GENERIC = /^(display|screen|tv|custom|presenter|green[- ]?room|av|general)?[ _-]*[0-9a-f]{4,}$/i;
/** A name that is the device's own id or a bare default tells nobody which screen it is. */
export const isUnnamed = (d: Pick<FleetDisplay, "id" | "name">): boolean => !d.name.trim() || d.name === d.id || GENERIC.test(d.name.trim());

export function fleetRows(displays: readonly FleetDisplay[], nowMs: number, targetVersion: string | null): FleetRow[] {
  return displays.map((d) => {
    const seen = Date.parse(d.lastSeenAt);
    const ageMs = Number.isFinite(seen) ? Math.max(0, nowMs - seen) : Number.POSITIVE_INFINITY;
    const attention: FleetRow["attention"] = [];
    if (d.retiredAt) attention.push({ kind: "retired", text: `Retired. The screen confirmed it stopped showing content at ${new Date(d.retiredAt).toLocaleString()}.` });
    else if (d.pendingCommand?.type === "retire") attention.push({ kind: "retire-pending", text: ageMs > OFFLINE_ATTENTION_MS ? "Retire sent, but the screen is offline, so it has NOT confirmed. It will clear when it reconnects. If the link is also still valid, revoke it." : "Retire sent; waiting for the screen to confirm." });
    if (!d.retiredAt) {
      if (isUnnamed(d)) attention.push({ kind: "unnamed", text: "Has no readable name. Name it so people know which screen it is." });
      if (ageMs > OFFLINE_ATTENTION_MS) attention.push({ kind: "offline", text: Number.isFinite(ageMs) ? `Not heard from for ${Math.round(ageMs / 60_000)} min.` : "Never heard from." });
      else if (ageMs > STALE_ATTENTION_MS) attention.push({ kind: "stale", text: "Heartbeat is late." });
      if (targetVersion && targetVersion !== "dev" && d.appVersion && d.appVersion !== targetVersion) attention.push({ kind: "old-version", text: `Running version ${d.appVersion}, current is ${targetVersion}. Reload it.` });
      else if (targetVersion && d.appVersion === undefined) { /* the database does not report versions: said once, not per row */ }
      if (d.type === "custom" && !d.profileId) attention.push({ kind: "no-profile", text: "A custom display with no profile assigned." });
    }
    return { display: d, ageMs, attention };
  });
}
export function fleetSummary(rows: readonly FleetRow[], versionsReported: boolean): string {
  const live = rows.filter((r) => !r.display.retiredAt);
  const need = live.filter((r) => r.attention.length > 0);
  const base = live.length === 0 ? "No displays registered." : need.length === 0 ? `${live.length} display${live.length === 1 ? "" : "s"}, none needing attention.` : `${need.length} of ${live.length} display${live.length === 1 ? "" : "s"} need${need.length === 1 ? "s" : ""} attention.`;
  return versionsReported ? base : `${base} Versions aren't reported on this database yet, so a display on an old build can't be spotted.`;
}
