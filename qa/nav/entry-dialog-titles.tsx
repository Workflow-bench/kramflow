import { createRoot } from "react-dom/client";
import { Button } from "@/components/ui/button";
import { Modal } from "@/components/ui/modal";
import { Sheet } from "@/components/ui/sheet";

// The shared dialog frames and a pair of large buttons, with ordinary words that must stay whole with enlarged text.
const cfg = (window as unknown as { __cfg: { kind: "modal" | "sheet" | "buttons" } }).__cfg;
// Words that fit the line at 200% text. A word wider than the line itself (e.g. "requirement" at 44px) still has to break.
const title = "Archive cue";
createRoot(document.getElementById("root")!).render(
  <main>
    {cfg.kind === "modal" && <Modal open onClose={() => {}} title={title}><p>Body</p></Modal>}
    {cfg.kind === "sheet" && <Sheet open onClose={() => {}} title={title}><p>Body</p></Sheet>}
    {cfg.kind === "buttons" && (
      <div className="flex flex-wrap gap-2 px-4">
        <Button size="lg" variant="primary">Previous</Button>
        <Button size="xl">Decline</Button>
      </div>
    )}
  </main>,
);
