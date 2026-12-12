"use client";

import Link from "next/link";
import { useEventId } from "@/lib/event-context";
import { useShowNeeds } from "@/lib/show-needs";
import { OperationalStatus } from "@/components/ui/operational-status";
import { ageLabel } from "@/lib/domain/requirements";

// What the show needs for the cue on and the cues next (KF-160, KF-163, KF-166), on the screen where it matters. It reports blockers and
// what is recorded; it never says "ready", and it says plainly when nothing is recorded or the data can't be read.
export function ShowNeedsStrip() {
  const eventId = useEventId();
  const n = useShowNeeds();
  if (n.status === "loading" || n.status === "disabled") return null;
  const link = (label: string) => <Link href={`/e/${eventId}/readiness`} className="underline underline-offset-2 hover:text-primary">{label}</Link>;
  if (n.status === "unavailable") return <p role="status" data-show-needs="unavailable" className="px-1 text-console-meta text-muted-2">Couldn&apos;t read the show&apos;s recorded needs. {link("Open Readiness")}</p>;
  if (n.recorded === 0) return <p data-show-needs="none" className="px-1 text-console-meta text-muted-2">No requirements are recorded, so readiness hasn&apos;t been assessed. {link("Record what the show needs")}</p>;
  const soon = n.upcoming && !n.upcoming.orderOnly ? [...n.upcoming.overdue, ...n.upcoming.soon] : [];
  if (n.imminent.length === 0 && soon.length === 0) {
    return (
      <p data-show-needs="clear" className="px-1 text-console-meta text-muted-2">
        No critical blockers recorded for what is on and next ({n.criticalTotal} critical need{n.criticalTotal === 1 ? "" : "s"} recorded in all). {link("Readiness")}
        {n.stalePoll && ` Last read ${ageLabel(n.ageMs / 60_000)} ago.`}
      </p>
    );
  }
  return (
    <section aria-label="Show needs" data-show-needs="blocking" className="rounded-control border border-status-red/40 bg-status-red/5 px-3 py-2 flex flex-col gap-1">
      <div className="flex items-center gap-2 flex-wrap">
        <OperationalStatus kind="critical" label={n.imminent.length > 0 ? `${n.imminent.length} critical need${n.imminent.length === 1 ? "" : "s"} for now and next` : `${soon.length} critical need${soon.length === 1 ? "" : "s"} due soon by the clock`} />
        <span className="text-console-meta">{link("Open Readiness")}</span>
        {n.stalePoll && <span className="text-console-meta text-status-orange">Last read {ageLabel(n.ageMs / 60_000)} ago</span>}
      </div>
      <ul className="text-console-meta text-muted flex flex-col gap-0.5">
        {n.imminent.slice(0, 3).map((b) => (<li key={b.requirementId}><strong className="text-primary">{b.title}</strong>: {b.cause}{b.owner ? ` · owner ${b.owner}` : " · no owner named"}</li>))}
        {n.imminent.length > 3 && <li>and {n.imminent.length - 3} more</li>}
        {soon.slice(0, 3).map((p) => (<li key={`t-${p.blocker.requirementId}`} data-due-soon><strong className="text-primary">{p.blocker.title}</strong>: {p.dueInMinutes < 0 ? `${Math.abs(p.dueInMinutes)} min past its planned start` : `due in ${p.dueInMinutes} min`}. {p.blocker.cause}</li>))}
        {soon.length > 3 && <li>and {soon.length - 3} more due soon</li>}
      </ul>
      {n.upcoming?.limitation && <p className="text-console-meta text-muted-2" data-time-limit>{n.upcoming.limitation}</p>}
    </section>
  );
}
