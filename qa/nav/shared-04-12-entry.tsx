import { createRoot } from "react-dom/client";
import { useEffect, useState } from "react";
import { Checkbox } from "@/components/ui/checkbox";
import { Disclosure } from "@/components/ui/disclosure";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { SectionNavigation } from "@/components/ui/section-navigation";

declare global { interface Window { __openDialog: () => void; __checked: boolean; __confirms: number } }

function App() {
  const [on, setOn] = useState(false);
  const [open, setOpen] = useState(false);
  const [variant, setVariant] = useState<"long" | "short" | "typed">("long");
  const [sec, setSec] = useState<"aud" | "dz">("aud");
  useEffect(() => { window.__openDialog = () => { setVariant("long"); setOpen(true); }; window.__confirms = 0; }, []);
  useEffect(() => { window.__checked = on; }, [on]);
  return (
    <main className="flex flex-col gap-4 p-4">
      <Checkbox checked={on} onChange={setOn} label="I understand this signs out every device" description="Closing first sends nothing." inputProps={{ "data-probe-ack": "" }} />
      <Checkbox checked={false} onChange={() => {}} label="Dense row" hideLabel />
      <Disclosure data-probe-disclosure title="Deleted auditoriums (2)" heading="h3" status={<span data-probe-status>May be out of date</span>} description="Restore keeps the same room.">
        <p>Body text</p>
      </Disclosure>
      <SectionNavigation items={[{ id: "aud", label: "Auditoriums" }, { id: "dz", label: "Danger Zone", tone: "danger" }]} value={sec} onValueChange={setSec} label="Probe sections" context="Probe" layout="compact" />
      {/* Real openers (a person's click or Enter), so focus return can be checked. */}
      <button id="open-long" onClick={() => { setVariant("long"); setOpen(true); }}>Open long</button>
      <button id="open-short" onClick={() => { setVariant("short"); setOpen(true); }}>Open short</button>
      <button id="open-typed" onClick={() => { setVariant("typed"); setOpen(true); }}>Open typed</button>
      <ConfirmDialog
        open={open}
        title={variant === "short" ? "Delete “Hall B”?" : "Delete “Annual Leadership and Volunteer Appreciation Gathering 2027”?"}
        description="The event and everything it holds are removed for everyone. This cannot be undone."
        confirmLabel="Delete event"
        tone="danger"
        requireTypedConfirmation={variant === "typed" ? { value: "DELETE", label: "Type DELETE to confirm" } : undefined}
        onConfirm={() => { window.__confirms += 1; setOpen(false); }}
        onCancel={() => setOpen(false)}
      >
        {variant === "typed" ? (
          <ul data-probe-long-body>{Array.from({ length: 14 }, (_, i) => <li key={i}>Removed with it: item {i + 1} of the plan, its cues, notes and history.</li>)}</ul>
        ) : null}
        <p data-probe-body-end>Last line of the body.</p>
      </ConfirmDialog>
    </main>
  );
}
createRoot(document.getElementById("root")!).render(<App />);
