import "./fixture";
import { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { OperationalReports } from "@/components/insight/operational-reports";
import { setSessionUserId } from "@/lib/auth/session-identity";

const w = window as unknown as Record<string, unknown>;
const cfg = (w.__cfg ?? {}) as { shows?: { id: string; label: string }[]; status?: "loading" | "error" | "ready" };
setSessionUserId("owner");
const EVENT_B_SHOWS = [{ id: "sB1", label: "B · Show" }];
function App() {
  const [event, setEvent] = useState("event-a");
  const [user, setUser] = useState("owner");
  const [shows, setShows] = useState(cfg.shows ?? [{ id: "s1", label: "Morning" }, { id: "s2", label: "Evening" }]);
  const [status, setStatus] = useState<"loading" | "error" | "ready">(cfg.status ?? "ready");
  useEffect(() => { w.__setShows = (s: { id: string; label: string }[]) => setShows(s); w.__setStatus = (s: "loading" | "error" | "ready") => setStatus(s); }, []);
  return (
    <>
      <button onClick={() => { setEvent("event-b"); setShows(EVENT_B_SHOWS); }}>Switch event</button>
      <button onClick={() => { setSessionUserId("viewer"); setUser("viewer"); }}>Switch account</button>
      <button onClick={() => { setSessionUserId(null); setUser("none"); }}>Sign out</button>
      <span data-user>{user}</span>
      <OperationalReports eventId={event} shows={shows} showsStatus={status} />
    </>
  );
}
const root = createRoot(document.getElementById("root")!);
root.render(<App />);
w.__unmount = () => root.unmount();
