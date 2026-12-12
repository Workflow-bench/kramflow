"use client";

import { useSearchParams } from "next/navigation";
import { useEventId } from "@/lib/event-context";
import { RecordsView } from "@/components/records/records-view";
import { EventShellHeader } from "@/components/operator/event-shell-header";
import { useConnectionStatus } from "@/lib/store";

// Coordination: the typed records around the plan (crew, resources, backstage, collaboration, run record, documents, templates).
// ?kind=comment&target=cue:ID opens the page on one cue's comments (or tasks), pre-filled and filtered to it.
export default function RecordsPage() {
  const q = useSearchParams();
  const t = q.get("target") ?? "";
  const [targetKind, targetId] = t.includes(":") ? [t.slice(0, t.indexOf(":")), t.slice(t.indexOf(":") + 1)] : ["", ""];
  const connection = useConnectionStatus();
  const eventId = useEventId();
  return (
    <div className="min-h-screen bg-background flex flex-col">
      <EventShellHeader title="Coordinate" connectionStatus={connection} />
      <RecordsView eventId={eventId} initialKind={q.get("kind")} target={targetKind && targetId ? { kind: targetKind, id: targetId } : null} />
    </div>
  );
}
