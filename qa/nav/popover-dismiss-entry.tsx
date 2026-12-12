"use client";
/* eslint-disable @typescript-eslint/no-explicit-any -- scripted page globals */
// Fixture for qa/nav/popover-dismiss.mounted.test.ts (whole-app audit F04/F05): the real shared Popover, OverflowMenu, Select,
// Modal and ConfirmDialog, mounted in real Chrome with the app CSS. Nothing here talks to a server.
import { useState } from "react";
import { createRoot } from "react-dom/client";
import { Popover } from "@/components/ui/popover";
import { OverflowMenu } from "@/components/ui/overflow-menu";
import { Select } from "@/components/ui/select";
import { Modal } from "@/components/ui/modal";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { ToastProvider } from "@/components/ui/toast";
import { Copy, FileText } from "lucide-react";

const w = window as any;
w.__menuCalls = 0;
w.__confirms = 0;

function App() {
  const [modal, setModal] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const [value, setValue] = useState("a");
  const items = Array.from({ length: 14 }, (_, i) => ({ label: `Menu item ${i + 1}`, icon: i % 2 ? Copy : FileText, onClick: () => { w.__menuCalls += 1; } }));
  return (
    <div style={{ padding: 16 }} className="flex flex-col gap-4">
      <div className="flex items-center gap-3">
        <Popover
          label="Probe popover"
          trigger={({ open, toggle, popupId }) => (
            <button id="pop-trigger" type="button" aria-expanded={open} aria-controls={popupId} onClick={toggle}>Open popover</button>
          )}
        >
          <div className="flex flex-col gap-1 p-2">
            <button id="pop-first" type="button">First inside</button>
            <button id="pop-confirm" type="button" onClick={() => setConfirm(true)}>Ask to confirm</button>
          </div>
        </Popover>
        <button id="after-popover" type="button">After popover</button>
      </div>
      <div className="flex justify-end"><OverflowMenu items={items} label="Probe menu" /></div>
      <button id="open-modal" type="button" onClick={() => setModal(true)}>Open modal</button>
      <ConfirmDialog
        open={confirm}
        title="Confirm the probe action?"
        description="Nothing is sent."
        confirmLabel="Confirm"
        onConfirm={() => { w.__confirms += 1; setConfirm(false); }}
        onCancel={() => setConfirm(false)}
      />
      <Modal open={modal} onClose={() => setModal(false)} title="Probe modal">
        <div className="flex flex-col gap-3">
          <Select value={value} onChange={setValue} aria-label="Probe select" options={[{ value: "a", label: "Alpha" }, { value: "b", label: "Bravo" }, { value: "c", label: "Charlie" }]} />
          <button id="modal-after" type="button">After select</button>
        </div>
      </Modal>
    </div>
  );
}

createRoot(document.getElementById("root")!).render(<ToastProvider><App /></ToastProvider>);
w.__ready = true;
