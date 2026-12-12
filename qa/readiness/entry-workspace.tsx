import "./fixture";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { ToastProvider } from "@/components/ui/toast";
import { EventSummaryProvider } from "@/lib/nav/event-summary";
import { ReadinessWorkspace } from "@/components/readiness/readiness-workspace";

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <ToastProvider>
      <EventSummaryProvider>
        <ReadinessWorkspace />
      </EventSummaryProvider>
    </ToastProvider>
  </StrictMode>
);
