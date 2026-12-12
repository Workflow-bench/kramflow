import "./records-fixture";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { ToastProvider } from "@/components/ui/toast";
import { RecordsView } from "@/components/records/records-view";
import { cfg, EVENT } from "./records-fixture";

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <ToastProvider>
      <RecordsView eventId={EVENT} initialKind={cfg.kind ?? "task"} />
    </ToastProvider>
  </StrictMode>
);
