// Priority-aware alert quieting (KF-366): the same notice repeated is one notice; low-urgency changes are grouped; critical ones stay in a clearly owned queue and are NEVER merged away.
// The function returns what it hid (counts), so "fewer alerts" can be measured next to "missed critical alerts" (which must stay zero).
export interface Alert { id: string; key: string; priority: "low" | "normal" | "urgent"; title: string; owner: string | null; at: number }
export interface Quieted { critical: Alert[]; grouped: { title: string; count: number; latestAt: number; ids: string[] }[]; normal: Alert[]; collapsedDuplicates: number; criticalCount: number }
export function quiet(alerts: readonly Alert[]): Quieted {
  const seen = new Map<string, Alert>();
  let dup = 0;
  for (const a of [...alerts].sort((x, y) => x.at - y.at)) {
    const have = seen.get(a.key);
    if (have && a.priority !== "urgent") { dup += 1; seen.set(a.key, { ...a, id: have.id }); continue; } // the latest copy stands in for a repeated non-critical notice
    seen.set(a.key + (a.priority === "urgent" && have ? `#${a.id}` : ""), a); // urgent notices are never collapsed into each other
  }
  const all = [...seen.values()];
  const critical = all.filter((a) => a.priority === "urgent").sort((a, b) => b.at - a.at);
  const normal = all.filter((a) => a.priority === "normal").sort((a, b) => b.at - a.at);
  const low = all.filter((a) => a.priority === "low");
  const groups = new Map<string, Quieted["grouped"][number]>();
  for (const a of low) { const g = groups.get(a.title) ?? { title: a.title, count: 0, latestAt: 0, ids: [] }; g.count += 1; g.latestAt = Math.max(g.latestAt, a.at); g.ids.push(a.id); groups.set(a.title, g); }
  return { critical, normal, grouped: [...groups.values()].sort((a, b) => b.latestAt - a.latestAt), collapsedDuplicates: dup, criticalCount: critical.length };
}
