import { createRoot } from "react-dom/client";
import { useEffect, useRef, useState } from "react";
import { Modal } from "@/components/ui/modal";
import { Sheet } from "@/components/ui/sheet";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { useDialogFocus } from "@/components/ui/use-dialog-focus";

declare global { interface Window { __openKind: (k: string) => void; __confirmed: number; __cancelled: number } }

// A dialog with no focusable control at all: exercises the zero-control containment rule of the shared hook.
function EmptyDialog({ open }: { open: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  useDialogFocus(open, ref);
  if (!open) return null;
  return <div ref={ref} role="dialog" aria-label="Empty probe" tabIndex={-1}>nothing to focus</div>;
}

function App() {
  const [kind, setKind] = useState("");
  useEffect(() => { window.__openKind = setKind; window.__confirmed = 0; window.__cancelled = 0; }, []);
  const close = () => setKind("");
  const closeTop = () => setKind((k) => (k === "stack" ? "modal" : "")); // the confirmation sits on top of the modal when stacked
  return (
    <>
      <main>
        {["modal", "sheet", "confirm", "empty"].map((k) => <button key={k} id={`open-${k}`} onClick={() => setKind(k)}>Open {k}</button>)}
      </main>
      <Modal title="Probe modal" open={kind === "modal" || kind === "stack"} onClose={close}>
        <button>Modal first action</button><button id="inner-confirm" onClick={() => setKind("stack")}>Open confirm</button><button>Modal last action</button>
      </Modal>
      <Sheet title="Probe sheet" open={kind === "sheet"} onClose={close}>
        <button>Sheet first action</button><button>Sheet last action</button>
      </Sheet>
      <ConfirmDialog
        title="Probe confirmation" tone="danger" confirmLabel="Delete it" cancelLabel="Keep it"
        open={kind === "confirm" || kind === "stack"}
        onConfirm={() => { window.__confirmed += 1; closeTop(); }}
        onCancel={() => { window.__cancelled += 1; closeTop(); }}
      />
      <EmptyDialog open={kind === "empty"} />
    </>
  );
}
createRoot(document.getElementById("root")!).render(<App />);
