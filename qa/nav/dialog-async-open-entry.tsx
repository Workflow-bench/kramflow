"use client";
/* eslint-disable @typescript-eslint/no-explicit-any -- scripted page globals */
// Fixture for qa/nav/dialog-async-open.mounted.test.ts: the real ConfirmDialog, Modal and Sheet opened by a NON-discrete update
// (a timer standing in for a resolved fetch), the way result/unknown-outcome dialogs open in the app. Nothing talks to a server.
import { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Modal } from "@/components/ui/modal";
import { Sheet } from "@/components/ui/sheet";

const w = window as any;
w.__sends = 0; w.__closed = [];

function App() {
  const [which, setWhich] = useState<"confirm" | "modal" | "sheet" | null>(null);
  useEffect(() => { w.__openLater = (k: "confirm" | "modal" | "sheet") => setTimeout(() => setWhich(k), 30); }, []);
  const close = (k: string) => { w.__closed.push(k); setWhich(null); };
  return (
    <div style={{ padding: 16 }}>
      <button id="opener" type="button" onClick={() => { w.__sends += 1; }}>Send request</button>
      <ConfirmDialog open={which === "confirm"} title="Not sure it was sent" description="Check before sending again." confirmLabel="Send again" onConfirm={() => close("confirm-ok")} onCancel={() => close("confirm")} />
      <Modal open={which === "modal"} onClose={() => close("modal")} title="Result"><button type="button">Inside modal</button></Modal>
      <Sheet open={which === "sheet"} onClose={() => close("sheet")} title="Details"><button type="button">Inside sheet</button></Sheet>
    </div>
  );
}
createRoot(document.getElementById("root")!).render(<App />);
w.__ready = true;
