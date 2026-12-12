"use client";

import { useEventId } from "@/lib/event-context";
import { useConnectionStatus } from "@/lib/store";
import { EventShellHeader } from "@/components/operator/event-shell-header";
import { BriefView } from "@/components/insight/brief-view";

// The brief: the caller handover brief (KF-365) and the executive overview (KF-412). Read-only; see BriefView.
export default function BriefPage() {
  const eventId = useEventId();
  const connection = useConnectionStatus();
  return (
    <main className="min-h-screen bg-background flex flex-col">
      <EventShellHeader title="Brief" connectionStatus={connection} />
      <BriefView eventId={eventId} />
    </main>
  );
}
