import { createRoot } from "react-dom/client";
import { CountdownText } from "@/components/ui/countdown-text";

// The countdown component alone, in the columns it is used in: every figure length, both directions.
type W = Record<string, unknown>;
const cfg = (window as unknown as { __cfg: W }).__cfg;
createRoot(document.getElementById("root")!).render(
  <main className="px-4">
    <div className="mx-auto w-full max-w-xs">
      <CountdownText remainingSeconds={cfg.seconds as number} isOverrun={cfg.over as boolean} size={cfg.size as string} className="text-console-headline text-primary" />
    </div>
    <button type="button" className="min-h-11">Next cue</button>
  </main>,
);
