"use client";

import { useEventId } from "@/lib/event-context";
import { useConnectionStatus } from "@/lib/store";
import { useSessions, useSessionsLoading, useSessionsRefreshError } from "@/lib/use-sessions";
import { EventShellHeader } from "@/components/operator/event-shell-header";
import { OperationalReports } from "@/components/insight/operational-reports";

// Fixed operational reports (KF-415): issued versus run, acknowledgements, resource exceptions. Read-only.
export default function ReportsPage() {
  const eventId = useEventId();
  const connection = useConnectionStatus();
  const sessions = useSessions();
  const loading = useSessionsLoading();
  const failed = useSessionsRefreshError();
  return (
    <main className="min-h-screen bg-background flex flex-col">
      <EventShellHeader title="Reports" connectionStatus={connection} />
      <OperationalReports eventId={eventId} shows={sessions.map((s) => ({ id: s.id, label: `${s.dayLabel} · ${s.sessionLabel}` }))} showsStatus={sessions.length > 0 ? "ready" : loading ? "loading" : failed ? "error" : "ready"} />
    </main>
  );
}
