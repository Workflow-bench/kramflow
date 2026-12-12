// Mounted harness for the Run record panel (components/operator/execution-log-panel.tsx) with the REAL live store and the REAL
// shared mutation lifecycle. Same scripted world as entry.tsx (fixture.ts): no server, database, display or broadcast.
import "./fixture";
import { createRoot } from "react-dom/client";
import { ToastProvider } from "@/components/ui/toast";
import { ExecutionLogPanel } from "@/components/operator/execution-log-panel";
import { sessions } from "./fixture";

createRoot(document.getElementById("root")!).render(
  <ToastProvider>
    <div style={{ maxWidth: 520, margin: "0 auto", padding: 12 }}>
      <ExecutionLogPanel session={sessions[0] as never} />
    </div>
  </ToastProvider>
);
