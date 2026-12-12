// The Settings page under React Strict Mode (effect setup, cleanup, setup; double render): the same entry as entry-settings.tsx, wrapped. Used by the Defaults harness.
// The ACTUAL Settings page (app/e/[eventId]/settings/page.tsx): real shell header, real section switcher (desktop list and the phone
// popover), real Navigation panel and real preference storage. Only the outside world is scripted (fixture.ts). It exists so the
// unsaved-draft behaviour is tested through the switcher that unmounts the panels, not through a panel that never unmounts.
import "./fixture";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { setSessionUserId } from "@/lib/auth/session-identity";
import { EventSummaryProvider } from "@/lib/nav/event-summary";
import { ToastProvider } from "@/components/ui/toast";
import SettingsPage from "@/app/e/[eventId]/settings/page";

type W = Window & { __cfg: Record<string, any>; __setUser: (id: string | null) => void }; // eslint-disable-line @typescript-eslint/no-explicit-any
const w = window as unknown as W;
w.__setUser = (id) => { setSessionUserId(id); };
if (w.__cfg.uid) setSessionUserId(w.__cfg.uid);
if (w.__cfg.stored) for (const [k, v] of Object.entries(w.__cfg.stored as Record<string, string>)) if (localStorage.getItem(k) === null) localStorage.setItem(k, v);
createRoot(document.getElementById("root")!).render(
  <StrictMode><ToastProvider>
    <EventSummaryProvider>
      <SettingsPage />
    </EventSummaryProvider>
  </ToastProvider></StrictMode>
);
