import "./cueform-fixture";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { ProgramForm } from "@/components/forms/program-form";

const w = window as unknown as Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const cfg = w.__cfg as Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
w.__saved = 0; w.__protect = null;
const sessionOptions = [{ id: "show-a", label: "Day 1 • Morning" }, { id: "show-b", label: "Day 2 • Evening" }];
const partitionsBySession = { "show-a": [{ id: "11111111-1111-4111-8111-111111111111", sessionId: "show-a", label: "Opening block", startTime: null }], "show-b": [] } as never;
const auditoriums = [{ id: "22222222-2222-4222-8222-222222222222", name: "Main Hall" }, { id: "33333333-3333-4333-8333-333333333333", name: "Annex" }];
createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <div style={{ width: cfg.width ?? 720, height: 1100 }}>
      <ProgramForm sessionId="show-a" sessionOptions={sessionOptions} partitionsBySession={partitionsBySession} eventId="event-1" auditoriums={auditoriums}
        programId={cfg.edit ? "p1" : undefined} initial={cfg.edit ? { name: "Keynote", presenter: "Asha", presenterContact: "asha@example.test", sessionId: "show-a", duration: 20 } : undefined} version={cfg.edit ? 5 : undefined}
        onSaved={() => { w.__saved++; }} onCancel={() => {}} onProtectionChange={(x) => { w.__protect = x; }} />
    </div>
  </StrictMode>,
);
