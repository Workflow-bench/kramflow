import "./group-fixture";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { CopyDialog } from "@/components/cue-sheet/copy-dialog";
import { MutationNotices, MutationProvider } from "@/components/cue-sheet/mutation-context";
const w = window as unknown as { __closed?: boolean; __copied?: string[] };
createRoot(document.getElementById("root")!).render(<StrictMode><MutationProvider onApplied={() => {}}><MutationNotices /><CopyDialog eventId="event-1" request={{ cueIds: ["a", "b"], label: "2 cues" }} shows={[{ id: "s1", label: "Day 1 Main" }, { id: "s2", label: "Day 2 Evening" }]} defaultShowId="s1" onClose={() => { w.__closed = true; }} onCopied={(id) => { (w.__copied ??= []).push(id); }} /></MutationProvider></StrictMode>);
export {};
