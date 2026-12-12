import "./fixture";
import { useState } from "react";
import { createRoot } from "react-dom/client";
import { BriefView } from "@/components/insight/brief-view";
import { setSessionUserId } from "@/lib/auth/session-identity";

const w = window as unknown as Record<string, unknown>;
setSessionUserId("owner");
function App() {
  const [event, setEvent] = useState("event-a");
  const [user, setUser] = useState("owner");
  return (
    <>
      <button onClick={() => setEvent("event-b")}>Switch event</button>
      <button onClick={() => { setSessionUserId("viewer"); setUser("viewer"); }}>Switch account</button>
      <button onClick={() => { setSessionUserId(null); setUser("none"); }}>Sign out</button>
      <span data-user>{user}</span>
      <BriefView eventId={event} />
    </>
  );
}
const root = createRoot(document.getElementById("root")!);
root.render(<App />);
w.__unmount = () => root.unmount();
