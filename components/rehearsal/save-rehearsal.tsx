"use client";

import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { AttemptStatus, MutationProvider, useAttempt, useMutations } from "@/components/cue-sheet/mutation-context";

// Inventory KF-149: keep a finished rehearsal as a NAMED run with its own timings and notes. Saving is deliberate and goes through
// the shared bounded lifecycle (strict success, unknown kept visible, never resent automatically). The run id is chosen here,
// before the first send, and the server refuses a second run with that id: so a save whose answer was lost can be checked, and
// repeating it cannot make a duplicate. The rehearsal itself never touches the live show or any display (see /api/.../rehearsals).
export interface RehearsalPassInput {
  programId: string;
  startedAt: string;
  endedAt: string | null;
}

function Inner({ eventId, showId, passes, defaultName }: { eventId: string; showId: string; passes: RehearsalPassInput[]; defaultName: string }) {
  const [runId] = useState(() => crypto.randomUUID());
  const [name, setName] = useState(defaultName);
  const [notes, setNotes] = useState("");
  const [saved, setSaved] = useState<string | null>(null);
  const { run } = useMutations();
  const key = `rehearsal:${runId}`;
  const attempt = useAttempt(key);
  const stuck = attempt?.phase === "pending" || attempt?.phase === "unknown";

  async function save() {
    if (stuck || name.trim().length < 3) return;
    const res = await run({
      key,
      label: `Save rehearsal “${name.trim()}”`,
      detail: notes.trim() || undefined,
      url: `/api/events/${encodeURIComponent(eventId)}/rehearsals`,
      body: { runId, showId, name: name.trim(), notes: notes.trim() || null, passes },
      confirms: (j) => (j as { ok?: unknown } | null)?.ok === true,
      okMessage: "Rehearsal saved. It is kept apart from the live show.",
      check: async () => {
        const r = await fetch(`/api/events/${encodeURIComponent(eventId)}/rehearsals?showId=${encodeURIComponent(showId)}`, { cache: "no-store" });
        const j = (await r.json()) as { rehearsals?: { runId: string }[] };
        return j.rehearsals?.some((x) => x.runId === runId) ? "The server has this rehearsal saved." : "The server does not list this rehearsal yet.";
      },
      stopWarning: "If it did go through, the rehearsal is already saved.",
    });
    if (res.kind === "ok") setSaved(res.message);
  }

  if (saved) return <p role="status" className="text-console-sm text-status-green">{saved}</p>;
  return (
    <section aria-label="Save this rehearsal" className="flex flex-col gap-2 rounded-panel border border-line-soft p-4 max-w-md">
      <h2 className="text-console-md text-primary">Keep this rehearsal</h2>
      <p className="text-console-meta text-muted-2">Saves your timings and notes as a named rehearsal. Nothing on any live screen or device is affected.</p>
      <label className="flex flex-col gap-1 text-console-sm">
        Name
        <Input value={name} onChange={(e) => setName(e.target.value)} maxLength={80} readOnly={stuck} />
      </label>
      <label className="flex flex-col gap-1 text-console-sm">
        Notes (optional)
        <Textarea value={notes} onChange={(e) => setNotes(e.target.value)} maxLength={1000} rows={2} readOnly={stuck} placeholder="e.g. Mic 2 crackled in the opening" />
      </label>
      {attempt && <AttemptStatus attempt={attempt} compact />}
      <div>
        <Button size="sm" onClick={save} disabled={stuck || name.trim().length < 3} loading={attempt?.phase === "pending"}>
          Save rehearsal
        </Button>
      </div>
    </section>
  );
}

export function SaveRehearsal(props: { eventId: string; showId: string; passes: RehearsalPassInput[]; defaultName: string }) {
  return (
    <MutationProvider onApplied={() => {}}>
      <Inner {...props} />
    </MutationProvider>
  );
}
