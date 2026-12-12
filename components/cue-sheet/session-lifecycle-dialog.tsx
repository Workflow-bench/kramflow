"use client";

import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Modal } from "@/components/ui/modal";
import { Textarea } from "@/components/ui/textarea";
import { AttemptStatus, useAttempt, useMutations } from "@/components/cue-sheet/mutation-context";
import { archiveReview, type ArchiveReview } from "@/lib/plan/archive-review";
import type { CloseoutRecord } from "@/lib/plan/closeout";
import { checkSessionFlags } from "@/lib/plan/mutation-checks";

// Inventory KF-021: archive or cancel a show WITH a reason. Neither deletes anything (issued versions and run records
// stay), and both can be undone from the same menu. A running show is refused by the server, and the refusal is shown.
export type LifecycleAction = "archive" | "cancel";

const COPY: Record<LifecycleAction, { title: string; lead: string; confirm: string; placeholder: string }> = {
  archive: {
    title: "Archive show",
    lead: "It leaves the working lists and the run picker. Its plan, issued versions and run history are kept, and you can restore it.",
    confirm: "Archive",
    placeholder: "e.g. Event finished",
  },
  cancel: {
    title: "Cancel show",
    lead: "It stays in the list, marked cancelled, so nobody wonders where it went. Nothing is deleted, and you can undo this.",
    confirm: "Cancel show",
    placeholder: "e.g. Speaker pulled out, show merged into Saturday",
  },
};

export function SessionLifecycleDialog({
  open,
  action,
  sessionId,
  sessionName,
  eventId,
  onClose,
  onDone,
}: {
  open: boolean;
  action: LifecycleAction;
  sessionId: string;
  sessionName: string;
  eventId: string;
  onClose: () => void;
  onDone: (message: string) => void;
}) {
  const [reason, setReason] = useState("");
  const copy = COPY[action];
  const { run, tracker } = useMutations();
  // The request outlives this dialog (closing never cancels or traps it). Only what THIS instance owns is touched after an
  // await, and only while it is still mounted; the parent is told either way and decides about anything that is not ours.
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const key = `session:${sessionId}:${action}`;
  const attempt = useAttempt(key);
  const sending = attempt?.phase === "pending";
  const stuck = attempt?.phase === "pending" || attempt?.phase === "unknown"; // no second send until this one is settled or stopped
  const ready = reason.trim().length >= 3;

  async function submit() {
    if (stuck || !ready) return;
    const frozen = reason.trim();
    const res = await run({
      key,
      label: `${copy.title}: ${sessionName}`,
      detail: frozen,
      url: `/api/sessions/${sessionId}/archive`,
      body: { eventId, action, reason: frozen },
      confirms: (j) => (j as { ok?: unknown } | null)?.ok === true,
      okMessage: action === "archive" ? `${sessionName} archived` : `${sessionName} cancelled`,
      check: checkSessionFlags(eventId, sessionId, sessionName),
      stopWarning: `If it did go through, ${sessionName} will already show as ${action === "archive" ? "archived" : "cancelled"}.`,
    });
    if (res.kind === "ok" && !tracker.isDisposed()) {
      if (mounted.current) setReason("");
      onDone(res.message);
    }
    // refused / unknown / blocked: the dialog stays, the reason stays, and the attempt's state is shown below
  }

  return (
    <Modal open={open} onClose={onClose} title={copy.title} size="sm">
      <div className="flex flex-col gap-3 pb-1">
        <p className="text-console-sm text-muted">{sessionName}</p>
        <p className="text-console-sm text-muted">{copy.lead}</p>
        {action === "archive" && open && <ArchiveReviewNote eventId={eventId} />}
        <label className="flex flex-col gap-1 text-console-sm">
          Reason (kept in the history)
          <Textarea value={reason} onChange={(e) => setReason(e.target.value)} maxLength={500} rows={3} placeholder={copy.placeholder} readOnly={stuck} />
        </label>
        {attempt && <AttemptStatus attempt={attempt} compact />}
        <div className="flex gap-2 justify-end">
          <Button variant="ghost" size="sm" onClick={onClose}>
            {sending ? "Close (keeps sending)" : "Back"}
          </Button>
          <Button variant={action === "cancel" ? "danger" : "primary"} size="sm" onClick={submit} loading={sending} disabled={!ready || stuck}>
            {copy.confirm}
          </Button>
        </div>
      </div>
    </Modal>
  );
}

/** KF-414: what is still open before archiving. It WARNS and links; it never blocks archiving and never changes what archiving means. Who finishes hours and the final export isn't recorded anywhere, so it is not guessed. */
function ArchiveReviewNote({ eventId }: { eventId: string }) {
  const [st, setSt] = useState<{ s: "loading" } | { s: "error" } | { s: "ready"; r: ArchiveReview }>({ s: "loading" });
  useEffect(() => {
    let live = true;
    const ctl = new AbortController();
    const t = setTimeout(() => ctl.abort(), 12_000);
    const get = (kind: string) => fetch(`/api/events/${encodeURIComponent(eventId)}/records?kind=${kind}`, { cache: "no-store", signal: ctl.signal }).then((r) => r.json());
    Promise.all([get("exception"), get("incident")])
      .then(([a, b]) => {
        if (!live) return;
        if (!a?.ok || !b?.ok) return setSt({ s: "error" });
        const recs = [...(a.records ?? []), ...(b.records ?? [])] as CloseoutRecord[];
        setSt({ s: "ready", r: archiveReview(recs, { hoursOwner: "not recorded", exportOwner: "not recorded" }) });
      })
      .catch(() => live && setSt({ s: "error" }))
      .finally(() => clearTimeout(t));
    return () => { live = false; ctl.abort(); clearTimeout(t); };
  }, [eventId]);
  return (
    <section aria-label="Still open before archiving" data-archive-review className="rounded-control border border-line-soft p-3 text-console-sm text-muted">
      <h3 className="text-console-label uppercase tracking-wide text-muted-2">Still open</h3>
      {st.s === "loading" && <p role="status">Checking what is still open…</p>}
      {st.s === "error" && <p role="alert">Couldn&apos;t check what is still open. That is not the same as nothing open. Archiving is still possible.</p>}
      {st.s === "ready" && <>
        <p>{st.r.sentence}</p>
        {st.r.items.length > 0 && <ul className="mt-1 list-disc pl-5 [overflow-wrap:anywhere]">{st.r.items.map((i) => <li key={i.id}>{i.text}</li>)}</ul>}
        <p className="mt-1 text-console-meta text-muted-2">Archiving goes ahead either way and these stay open in the record. Close them under Coordinate. Returned gear, crew handoffs, and who finishes hours and the final export aren&apos;t recorded in KramFlow, so they are not listed.</p>
      </>}
    </section>
  );
}
