"use client";

import { useSearchParams } from "next/navigation";
import { useEventId } from "@/lib/event-context";
import { EventShellHeader } from "@/components/operator/event-shell-header";
import { useConnectionStatus } from "@/lib/store";
import { LensView } from "@/components/lens/lens-view";

// Department lenses: audio, lighting, playback, stage. Read only; ?dept= opens one.
export default function LensPage() {
  const q = useSearchParams();
  const connection = useConnectionStatus();
  return (
    <div className="min-h-screen bg-background flex flex-col">
      <EventShellHeader title="Departments" connectionStatus={connection} />
      <LensView eventId={useEventId()} initialDept={q.get("dept")} />
    </div>
  );
}
