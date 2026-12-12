// R3 (review H1-H3): the ACTUAL event access guard with the real session identity primitive, around a minimal private page
// that also renders into <body> through the guard's EventPortal (as the session popover's dialogs do). Lets a test switch accounts, change the event, unmount and
// remount, run under Strict Mode, or keep two contexts live at once. Outside world scripted (access-guard-fixture.ts).
/* eslint-disable @typescript-eslint/no-explicit-any */
import "./access-guard-fixture";
import { StrictMode, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { setSessionUserId } from "@/lib/auth/session-identity";
import { EventAccessProvider, EventPortal, isEventAccessWithdrawn } from "@/lib/event-access";

const w = window as any;
setSessionUserId(w.__cfg.uid === undefined ? "user-aaaa" : w.__cfg.uid);
w.__setUser = (id: string | null) => setSessionUserId(id);
w.__withdrawn = (id: string) => isEventAccessWithdrawn(id);

function PrivatePage({ eventId }: { eventId: string }) {
  return (
    <>
      <div data-private={eventId}>Private information of {eventId}</div>
      <EventPortal><div data-portal-private={eventId}>Private popover of {eventId}</div></EventPortal>
    </>
  );
}
function App() {
  const [events, setEvents] = useState<string[]>(w.__cfg.events ?? ["event-1"]);
  const [mounted, setMounted] = useState(true);
  useEffect(() => { w.__setEvents = setEvents; w.__mount = setMounted; }, []);
  if (!mounted) return null;
  return <>{events.map((e, i) => <EventAccessProvider key={i} eventId={e}><PrivatePage eventId={e} /></EventAccessProvider>)}</>;
}
createRoot(document.getElementById("root")!).render(w.__cfg.strict ? <StrictMode><App /></StrictMode> : <App />);
