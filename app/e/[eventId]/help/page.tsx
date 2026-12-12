"use client";

import { useEventId, useIsOwner, useCanEdit } from "@/lib/event-context";
import { useConnectionStatus } from "@/lib/store";
import { EventShellHeader } from "@/components/operator/event-shell-header";
import { HelpView } from "@/components/onboarding/help-view";

// Help: a runnable example, role introductions, bringing a plan in, rehearsal, and the honest limits (KF-006/007/008/354/355).
export default function HelpPage() {
  const eventId = useEventId();
  const connection = useConnectionStatus();
  const owner = useIsOwner();
  const canEdit = useCanEdit();
  return (
    <main className="min-h-screen bg-background flex flex-col">
      <EventShellHeader title="Help" connectionStatus={connection} />
      <HelpView eventId={eventId} initialRole={owner ? "admin" : canEdit ? "crew" : "crew"} />
    </main>
  );
}
