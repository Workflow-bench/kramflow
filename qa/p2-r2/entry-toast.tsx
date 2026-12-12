import "../run-authority/fixture";
import { useEffect } from "react";
import { createRoot } from "react-dom/client";
import { ToastProvider, useToast } from "@/components/ui/toast";
import { ControlsPanel } from "@/components/operator/controls-panel";

const session = { id: "session-a", sheetName: "a", eventName: "E", dayLabel: "Day 1", sessionLabel: "Morning", partitions: [], items: [1, 2, 3, 4].map((n) => ({ id: `p${n}`, order: n, type: "item", title: `Cue ${n}`, kicker: null, itemCode: null, presenter: null, presenterRequirement: null, presenterContact: null, sectionLabel: null, partitionId: null, scheduledStart: null, scheduledEnd: null, timeIsComputed: false, durationMinutes: 5, audio: { mic: false, track: false }, video: { sidescreen: "none", backdrop: false, pptSide: false }, lights: { hall: null, stage: null }, cameraAngle: null, props: null, curtains: null, stageNotes: null, team: null, notes: null, status: "confirmed", colorTag: null, auditoriumId: null })) };
function Fire() { const t = useToast(); useEffect(() => { (window as unknown as { __toast: (m: string) => void }).__toast = (m) => t.error(m); }, [t]); return null; }
createRoot(document.getElementById("root")!).render(<ToastProvider><Fire /><div style={{ maxWidth: 420, margin: "0 auto", padding: 12, paddingTop: 210 }} data-run-phone-model><ControlsPanel session={session as never} broadcastAction={() => {}} hideSecondaryTools /></div></ToastProvider>);
