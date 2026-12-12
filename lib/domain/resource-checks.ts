import { milestoneState, usableSupply, type Item, type MilestoneState, type Signal } from "@/lib/domain/resource-rules";
import type { CrewFindings, CrewRecord } from "@/lib/domain/crew-checks";
import { accessFreshness, ackStatus, pastRetention, providerOf, PROVIDER_LABEL, type DocLite } from "@/lib/domain/doc-rules";

// Findings for the Coordination checks panel, as plain sections of sentences. Signals only: nothing here changes a record.
export interface Section { title: string; items: string[] }

export function resourceSections(records: readonly CrewRecord[], nowMs: number): Section[] {
  const late = records.filter((r) => r.kind === "delivery_milestone").map((r) => ({ r, s: milestoneState((r.state ?? "pending") as MilestoneState, String(r.data.dueAt ?? ""), nowMs) })).filter((x) => x.s === "late").map((x) => `${x.r.data.resource}: due ${new Date(String(x.r.data.dueAt)).toLocaleString()} and not delivered.`);
  const items: Item[] = records.filter((r) => r.kind === "resource_item").map((r) => ({ id: r.id, label: String(r.data.label ?? ""), mode: r.data.mode === "serialized" ? "serialized" : "bulk", quantity: r.data.quantity as number | undefined, serial: r.data.serial as string | undefined, accessoryOf: r.data.accessoryOf as string | undefined, consumable: r.data.consumable === true }));
  const signals: Signal[] = records.filter((r) => r.kind === "maintenance_signal").map((r) => ({ resource: String(r.data.resource ?? ""), state: (r.state ?? "ok") as Signal["state"] }));
  const out = signals.filter((s) => s.state === "out_of_service").map((s) => {
    const label = items.find((i) => i.serial?.toLowerCase() === s.resource.toLowerCase())?.label;
    const sup = label ? usableSupply(items, signals, label) : null;
    return `${s.resource} is out of service${sup ? `; ${sup.usable} ${label} still usable` : ""}.`;
  });
  const due = signals.filter((s) => s.state === "due").map((s) => `${s.resource} is due for service.`);
  const zero = items.filter((i) => i.consumable && i.mode === "bulk" && (i.quantity ?? 0) === 0).map((i) => `${i.label}: consumable at zero.`);
  const open = records.filter((r) => r.kind === "substitution" && r.state === "proposed").map((r) => `${r.data.original} → ${r.data.substitute}: waiting for someone else to review.`);
  return [{ title: "Late deliveries", items: late }, { title: "Out of service", items: out }, { title: "Due for service", items: due }, { title: "Consumables at zero", items: zero }, { title: "Substitutions awaiting review", items: open }].filter((s) => s.items.length > 0);
}

export function crewSections(f: CrewFindings): Section[] {
  return [
    { title: "Unanswered offers past their reply-by time", items: f.expiredOffers.map((o) => `${o.person} (${o.role})`) },
    { title: "Assignment conflicts", items: f.conflicts.map((c) => `${c.person}: ${c.kind === "overlap" ? "two assignments overlap" : `only ${c.gapMinutes} min between assignments`}.`) },
    { title: "Fatigue signals", items: f.signals.map((s) => `${s.person}: ${s.detail}`) },
    { title: "Credentials", items: f.credentials.map((c) => `${c.person}: ${c.detail}`) },
  ].filter((s) => s.items.length > 0);
}

/** Stage-clear dependencies not yet cleared (KF-201): what must finish before the next appearance. Display only; it never holds or advances a cue. */
export function backstageSections(records: readonly CrewRecord[], cueTitle: (id: string) => string | undefined = () => undefined): Section[] {
  const dep = records.filter((r) => r.kind === "stage_clear");
  const name = (id: unknown) => cueTitle(String(id)) ?? String(id);
  const line = (r: CrewRecord) => `Before ${name(r.data.toCue)}: ${r.data.what} (after ${name(r.data.fromCue)}${r.data.turnaroundMinutes ? `, ${r.data.turnaroundMinutes} min turnaround` : ""}).`;
  return [
    { title: "Blocked", items: dep.filter((r) => r.state === "blocked").map(line) },
    { title: "Not cleared yet", items: dep.filter((r) => r.state === "pending").map(line) },
  ].filter((x) => x.items.length > 0);
}

/** Open work that needs a person (KF-169, 170, 414): overdue tasks, exceptions still open after `staleMinutes`, proposals waiting, comments not resolved. */
export function collabSections(records: readonly CrewRecord[] & { createdAt?: string }[], nowMs: number, staleMinutes = 60): Section[] {
  const rs = records as unknown as (CrewRecord & { createdAt?: string; updatedAt?: string })[];
  const overdue = rs.filter((r) => r.kind === "task" && r.state !== "done" && typeof r.data.dueAt === "string" && Date.parse(r.data.dueAt) < nowMs).map((r) => `${r.data.title}${r.data.owner ? ` (${r.data.owner})` : " (no owner)"}: due ${new Date(String(r.data.dueAt)).toLocaleString()}.`);
  const unowned = rs.filter((r) => r.kind === "task" && r.state !== "done" && !r.data.owner && !r.data.ownerUserId).map((r) => `${r.data.title}: nobody owns it.`);
  const open = rs.filter((r) => r.kind === "exception" && r.state !== "closed").map((r) => {
    const since = r.createdAt ? Date.parse(r.createdAt) : NaN;
    const age = Number.isFinite(since) ? Math.round((nowMs - since) / 60_000) : null;
    return `${r.data.summary} — ${r.state}${age !== null && age >= staleMinutes ? `, open ${age >= 120 ? `${Math.round(age / 60)} h` : `${age} min`}` : ""}${r.data.owner ? ` (${r.data.owner})` : " (no owner)"}.`;
  });
  const proposals = rs.filter((r) => r.kind === "proposal" && r.state === "open").map((r) => `${r.data.field}: “${String(r.data.proposed).slice(0, 60)}” is waiting for an editor.`);
  const comments = rs.filter((r) => r.kind === "comment" && r.state === "open" && !r.data.parentId).length;
  return [
    { title: "Overdue tasks", items: overdue }, { title: "Tasks with no owner", items: unowned }, { title: "Open exceptions", items: open }, { title: "Proposals waiting", items: proposals },
    { title: "Unresolved comments", items: comments > 0 ? [`${comments} comment thread${comments === 1 ? "" : "s"} still open.`] : [] },
  ].filter((x) => x.items.length > 0);
}

/** Documents and media (KF-230, 232, 233, 234): links nobody checked or that failed, versions waiting for acknowledgement, retention due, media not tested. */
export function mediaSections(records: readonly CrewRecord[], nowMs: number): Section[] {
  const docs = records.filter((r) => r.kind === "tech_doc");
  const acks = records.filter((r) => r.kind === "doc_ack").map((r) => ({ docId: String(r.data.docId), label: String(r.data.label ?? ""), version: String(r.data.version ?? "") }));
  const lite = (r: CrewRecord): DocLite => ({ id: r.id, title: String(r.data.title ?? ""), version: String(r.data.version ?? ""), state: r.state, supersedes: r.data.supersedes as string | undefined, retainUntil: r.data.retainUntil as string | undefined, sensitive: r.data.sensitive === true, requiresAck: r.data.requiresAck as string[] | undefined });
  const approved = docs.filter((r) => r.state === "approved");
  const links = approved.filter((r) => r.data.url).map((r) => ({ r, f: accessFreshness(r.data.checkedAt as string | undefined, r.data.accessible as string | undefined, nowMs) })).filter((x) => x.f.state === "never" || x.f.state === "old" || String(x.r.data.accessible) === "no").map((x) => `${x.r.data.title} v${x.r.data.version} (${PROVIDER_LABEL[providerOf(x.r.data.url as string)]}): ${x.f.text}`);
  const waiting = approved.flatMap((r) => { const st = ackStatus(lite(r), acks.filter((a) => a.docId === r.id)); return st.waiting.length ? [`${r.data.title} v${r.data.version}: waiting for ${st.waiting.join(", ")}.`] : []; });
  const retention = pastRetention(docs.map(lite), nowMs).map((d) => `${d.title} v${d.version}${d.sensitive ? " (sensitive)" : ""}: keep-until date has passed. Remove it or extend the date.`);
  const media = records.filter((r) => r.kind === "media_tech" && r.data.preload !== "tested").map((r) => `Media ${String(r.data.assetId).slice(0, 8)}…: ${String(r.data.preload).replace("_", " ")} on ${String(r.data.destination).replace(/_/g, " ")}.`);
  return [{ title: "Links to check", items: links }, { title: "Waiting for acknowledgement", items: waiting }, { title: "Past retention", items: retention }, { title: "Media not tested", items: media }].filter((s) => s.items.length > 0);
}
