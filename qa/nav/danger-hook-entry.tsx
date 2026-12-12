// The REAL useEventDanger and tracker in a consumer that can be REALLY unmounted (optionally under Strict Mode), recording
// every callback it is given (Settings 12 R1, M1). Transport is scripted by qa/nav/danger-r1-fixture.ts.
/* eslint-disable @typescript-eslint/no-explicit-any, react-hooks/immutability -- a harness that hands the hook's value to the test */
import "./danger-r1-fixture"; // imported directly: this entry uses no module that would pull the shared "@fixture" in
import { StrictMode, useState } from "react";
import { createRoot } from "react-dom/client";
import { setSessionUserId } from "@/lib/auth/session-identity";
import { useEventDanger } from "@/components/forms/use-event-danger";

const w = window as any;
w.__setUser = (id: string | null) => setSessionUserId(id);
setSessionUserId("user-aaaa");
w.__callbacks = [];
const note = (name: string) => (...a: unknown[]) => void w.__callbacks.push([name, a[0]]);
function Consumer() {
  const x = useEventDanger("r1-hook", { deleted: note("deleted"), transferred: note("transferred"), lost: note("lost"), late: note("late") });
  w.__danger = x;
  return <div data-load={x.dialog?.load ?? "closed"} data-risk={x.risk} data-target={x.dialog?.target ?? ""}>{x.warnings.length} warnings</div>;
}
function App() {
  const [shown, setShown] = useState(true);
  w.__unmount = () => setShown(false);
  return shown ? <Consumer /> : <div>Unmounted</div>;
}
createRoot(document.getElementById("root")!).render(w.__cfg.strict ? <StrictMode><App /></StrictMode> : <App />);
