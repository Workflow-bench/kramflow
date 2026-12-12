// Mounted harness for the ACTUAL Run controls panel (components/operator/controls-panel.tsx) with the REAL live store
// (lib/store.tsx, LiveCommandClient) and the REAL authority strip. Only the outside world is replaced: the Supabase browser
// client (scripted live row, scripted claim log, a realtime channel the test can push into) and fetch (an in-page queue the
// test answers by hand). Nothing leaves the page: no server, database, display or broadcast is involved.
import "./fixture";
import { createRoot } from "react-dom/client";
import { ToastProvider } from "@/components/ui/toast";
import { ControlsPanel } from "@/components/operator/controls-panel";

const session = {
  id: "session-a", sheetName: "a", eventName: "E", dayLabel: "Day 1", sessionLabel: "Morning", partitions: [],
  items: [1, 2, 3, 4].map((n) => ({ id: `p${n}`, order: n, type: "item", title: `Cue ${n}`, kicker: null, itemCode: null, presenter: null, presenterRequirement: null, presenterContact: null, sectionLabel: null, partitionId: null, scheduledStart: null, scheduledEnd: null, timeIsComputed: false, durationMinutes: 10, audio: { mic: false, track: false }, video: { sidescreen: "none", backdrop: false, pptSide: false }, lights: { hall: null, stage: null }, cameraAngle: null, props: null, curtains: null, stageNotes: null, team: null, notes: null, status: "confirmed", colorTag: null, auditoriumId: null })),
};
createRoot(document.getElementById("root")!).render(
  <ToastProvider>
    <div style={{ maxWidth: 420, margin: "0 auto", padding: 12 }}>
      <ControlsPanel session={session as never} broadcastAction={(m) => (window as unknown as { __broadcasts: string[] }).__broadcasts.push(m)} hideSecondaryTools />
    </div>
  </ToastProvider>
);
