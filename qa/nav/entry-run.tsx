// The ACTUAL Run page (app/e/[eventId]/operator/page.tsx) with the real shell header, real live store, real controls and authority strip.
// Only the outside world is scripted (fixture.ts). Used to measure how much of the screen the header takes and where the critical
// command group lands at short heights.
import "./fixture";
import { createRoot } from "react-dom/client";
import { setSessionUserId } from "@/lib/auth/session-identity";
import { EventSummaryProvider } from "@/lib/nav/event-summary";
import { ToastProvider } from "@/components/ui/toast";
import RunPage from "@/app/e/[eventId]/operator/page";

setSessionUserId("user-aaaa");
createRoot(document.getElementById("root")!).render(
  <ToastProvider>
    <EventSummaryProvider>
      <RunPage />
    </EventSummaryProvider>
  </ToastProvider>
);
