// The REAL Dashboard event list with the scripted routes of qa/nav/danger-fixture.ts (Settings 12).
/* eslint-disable @typescript-eslint/no-explicit-any */
import "./fixture";
import { createRoot } from "react-dom/client";
import { setSessionUserId } from "@/lib/auth/session-identity";
import { ToastProvider } from "@/components/ui/toast";
import { EventsDashboard } from "@/components/dashboard/events-dashboard";

const w = window as any;
w.__setUser = (id: string | null) => setSessionUserId(id);
if (w.__cfg.uid) setSessionUserId(w.__cfg.uid);
createRoot(document.getElementById("root")!).render(
  <ToastProvider>
    <EventsDashboard initialEvents={[{ id: "event-1", name: "Spring Gala", created_at: "2026-10-01T00:00:00Z", role: "owner" }, { id: "event-2", name: "Autumn Fair", created_at: "2026-10-02T00:00:00Z", role: "owner" }]} />
  </ToastProvider>
);
