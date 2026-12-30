"use client";

import { FIELD_OWNERSHIP, type Ownership } from "@/lib/domain/field-ownership";

// Inventory KF-300 / KF-020: a plain statement of where each kind of data comes from and when it changes. Read-only: it describes the rules the app follows, it does not change them.
// Settings 02 wording: concrete scope and timing instead of "who wins". An import copies approved data once; later edits belong to the saved KramFlow plan; nothing keeps syncing unless
// an entry in the ownership contract says a connector does (derived below, so this text cannot drift from the contract).
const DIRECTION: Record<string, string> = {
  none: "Edited here",
  "inbound-once": "Copied in once",
  "inbound-continuous": "Kept in sync from outside",
  outbound: "Sent out",
  bidirectional: "Syncs both ways",
};

/** What happens to this kind of data and when, in words that name the actual approved scope. */
export function updateSentence(o: Ownership): string {
  switch (o.direction) {
    case "none": return "Stored and changed in KramFlow. Nothing outside updates it.";
    case "inbound-once": return "Approved data is copied into KramFlow once and replaces the scope named above. Later edits are stored in KramFlow. Nothing keeps syncing from the file or document afterwards.";
    case "inbound-continuous": return "Brought in again and again by an enabled connector, which keeps the copy up to date.";
    case "bidirectional": return "Kept the same in both places by an enabled connector.";
    case "outbound": return o.scope.toLowerCase().startsWith("none enabled") ? "Off. Nothing is sent to any device from here today." : "Sent out from KramFlow when you trigger it.";
    default: return "";
  }
}

export function DataOwnershipPanel() {
  const continuous = FIELD_OWNERSHIP.some((o) => o.direction === "inbound-continuous" || o.direction === "bidirectional");
  return (
    <details className="rounded-panel border border-line-soft">
      <summary className="cursor-pointer rounded-panel px-fit-4 py-3 text-console-sm font-medium text-primary hover:bg-card-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent [@media(pointer:coarse)]:min-h-11">
        Data sources and updates
      </summary>
      <p className="border-t border-line-soft px-fit-4 py-3 text-console-meta text-muted">
        Where each kind of data comes from, and when it changes. {continuous ? "Some connectors keep data in sync; each is marked below." : "No import keeps syncing: each one copies once, and edits you make afterwards are stored in KramFlow."}
      </p>
      <ul className="flex flex-col divide-y divide-line-soft border-t border-line-soft">
        {FIELD_OWNERSHIP.map((o) => (
          <li key={o.key} className="flex flex-col gap-1 px-4 py-3">
            <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
              <span className="text-console-sm text-primary">{o.label}</span>
              <span className="text-console-meta text-muted-2">{DIRECTION[o.direction] ?? o.direction}</span>
            </div>
            <p className="text-console-meta text-muted [overflow-wrap:anywhere]">{o.scope}</p>
            <p className="text-console-meta text-muted-2">{updateSentence(o)}</p>
            <p className="text-console-meta text-muted-2 [overflow-wrap:anywhere]">If it fails: {o.onFailure}</p>
          </li>
        ))}
      </ul>
    </details>
  );
}
