// The ACTUAL Run page inside the event access guard (lib/event-access.tsx), as the event layout mounts it. Outside world scripted.
import "./access-fixture";
import { createRoot } from "react-dom/client";
import { setSessionUserId } from "@/lib/auth/session-identity";
import { EventSummaryProvider } from "@/lib/nav/event-summary";
import { EventAccessProvider } from "@/lib/event-access";
import { ToastProvider } from "@/components/ui/toast";
import RunPage from "@/app/e/[eventId]/operator/page";

setSessionUserId("user-aaaa");
createRoot(document.getElementById("root")!).render(
  <ToastProvider>
    <EventSummaryProvider>
      <EventAccessProvider eventId="event-1">
        <RunPage />
      </EventAccessProvider>
    </EventSummaryProvider>
  </ToastProvider>
);
