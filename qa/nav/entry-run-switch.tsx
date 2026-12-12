// The ACTUAL Run page with a switchable account identity (session switching tests). Outside world scripted.
import "./session-switch-fixture";
import { createRoot } from "react-dom/client";
import { setSessionUserId } from "@/lib/auth/session-identity";
import { EventSummaryProvider } from "@/lib/nav/event-summary";
import { ToastProvider } from "@/components/ui/toast";
import RunPage from "@/app/e/[eventId]/operator/page";

(window as unknown as { __setUser: (id: string | null) => void }).__setUser = (id) => setSessionUserId(id);
setSessionUserId("user-aaaa");
createRoot(document.getElementById("root")!).render(
  <ToastProvider>
    <EventSummaryProvider>
      <RunPage />
    </EventSummaryProvider>
  </ToastProvider>
);
