// Inventory KF-256: ordering and gaps in the live-state stream. Each write to the live row bumps its version by exactly one, so what a
// screen receives can be judged without guessing:
//   next      the version right after the one it has: apply it.
//   same      the version it already has (an echo of its own write): nothing to do.
//   stale     older than what it has: a late delivery, never applied (it would roll the screen back).
//   gap       newer by MORE than one: at least one change was missed. Do NOT show this row as current; re-read the live state first
//             and mark the screen as catching up until that finishes.
//   unversioned  no usable version: cannot be ordered, so it is not trusted; re-read.
export type VersionVerdict = "next" | "same" | "stale" | "gap" | "unversioned" | "first";

export function classifyVersion(last: number | null, incoming: unknown): VersionVerdict {
  if (typeof incoming !== "number" || !Number.isFinite(incoming)) return "unversioned";
  if (last === null) return "first";
  if (incoming === last) return "same";
  if (incoming < last) return "stale";
  return incoming === last + 1 ? "next" : "gap";
}
