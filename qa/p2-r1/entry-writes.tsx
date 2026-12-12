import "./writes-fixture";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { cfg, EVENT, sessions } from "./writes-fixture";
import { CopyDialog } from "@/components/cue-sheet/copy-dialog";
import { DeletedCuesDialog } from "@/components/cue-sheet/deleted-cues-dialog";
import { useEffect, useRef } from "react";
import { ScriptEditorDialog, newScriptDraft, scriptDraftDirty, type LateConfirm, type ScriptDraft } from "@/components/readiness/script-blocks-panel";
import { FormHistoryProvider } from "@/components/readiness/form-history";
import { useFormDraft } from "@/components/readiness/use-form-draft";
import { FieldsHost } from "../p2-r2/fields-host";
import { MutationNotices, MutationProvider, MutationScope, useCreateMutations } from "@/components/cue-sheet/mutation-context";

// The Script page's own ownership, in miniature: the form draft and the unanswered saves live ABOVE the dialog (as in components/readiness/script-page.tsx).
function ScriptHarness() {
  const form = useFormDraft<ScriptDraft>(scriptDraftDirty);
  const lateRef = useRef<LateConfirm>(() => {});
  const mutations = useCreateMutations((a) => lateRef.current(a ? { key: a.key, label: a.label } : null));
  const begun = useRef(false);
  const shown = useRef(false);
  const { start, draft } = form;
  useEffect(() => { // opens the editor once, as the page's "Edit script" does; once it has been shown, a missing draft means it was closed
    if (!begun.current) { begun.current = true; start(newScriptDraft("c1", "Opening")); }
    if (draft) shown.current = true;
    else if (shown.current) (window as unknown as { __closed: boolean }).__closed = true;
  }, [start, draft]);
  return <MutationScope value={mutations}><ScriptEditorDialog form={form} eventId={EVENT} blocks={[]} onChanged={() => {}} lateRef={lateRef} /></MutationScope>;
}

const view = cfg.view ?? "connections";
const node =
  view === "fields" ? <FieldsHost eventId={EVENT} />
  : view === "copy" ? <MutationProvider onApplied={() => {}}><MutationNotices /><CopyDialog eventId={EVENT} request={{ cueIds: ["c1"], label: "Opening" }} shows={[{ id: "s1", label: "Day 1 Main" }]} defaultShowId="s1" onClose={() => { (window as unknown as { __closed: boolean }).__closed = true; }} onCopied={() => {}} /></MutationProvider>
  : view === "restore" ? <MutationProvider onApplied={() => {}}><MutationNotices /><DeletedCuesDialog eventId={EVENT} open onClose={() => { (window as unknown as { __closed: boolean }).__closed = true; }} onRestored={() => {}} /></MutationProvider>
  : <FormHistoryProvider><ScriptHarness /></FormHistoryProvider>;
void sessions;
createRoot(document.getElementById("root")!).render(<StrictMode>{node}</StrictMode>);
