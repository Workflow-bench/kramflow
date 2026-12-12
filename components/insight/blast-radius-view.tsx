"use client";

import type { BlastRadius } from "@/lib/insight/blast-radius";

// What a change would touch, on one surface (KF-364). Only links the system knows are listed; where its coverage ends is said in words. It changes nothing.
export function BlastRadiusView({ b }: { b: BlastRadius }) {
  return (
    <section aria-label="What this change touches" data-blast-radius className="mt-2 flex flex-col gap-2 rounded-control border border-line-soft p-3 text-console-sm text-muted">
      <h3 className="text-console-label uppercase tracking-wide text-muted-2">What this change touches</h3>
      <p><span className="text-primary">Timing.</span> {b.timing.sentence}</p>
      <p><span className="text-primary">People.</span> {b.people.length === 0 ? "No one is linked to these cues through a recorded requirement." : b.people.map((p) => `${p.label} (${p.via}${p.hasAccount ? "" : ", no account"})`).join("; ")}</p>
      <p><span className="text-primary">Equipment and spaces.</span> {b.equipment.length === 0 ? "None recorded." : b.equipment.join("; ")}</p>
      <p><span className="text-primary">Media and documents.</span> {b.media.length === 0 ? "None recorded." : b.media.join("; ")}</p>
      <p><span className="text-primary">Screens.</span> {b.screens}</p>
      <p><span className="text-primary">Acknowledgements.</span> {b.acknowledgements.sentence}</p>
      <ul className="list-disc pl-5 text-console-meta text-muted-2 [overflow-wrap:anywhere]">{b.unknown.map((u, i) => <li key={i}>{u}</li>)}</ul>
    </section>
  );
}
