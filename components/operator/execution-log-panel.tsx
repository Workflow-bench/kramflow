"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { SectionLabel } from "@/components/ui/section-label";
import { AttemptStatus, MutationProvider, useAttempt, useMutations } from "@/components/cue-sheet/mutation-context";
import { useEventClock, useEventId, useCan } from "@/lib/event-context";
import { formatClockTime } from "@/lib/timing";
import type { RunEventRow } from "@/lib/plan/execution-log";
import { getLive, getNext, type LiveState, type Session } from "@/lib/types";
import { useEventStore } from "@/lib/store";
import { BUDGETS, DESIGN_VALUES, summarizeAll } from "@/lib/live-budgets";

// Inventory KF-140 / KF-141 / KF-142 / KF-143: what actually happened in this run, as the server recorded it, and the two things a
// person may add: that a cue was called to STANDBY or a department RESPONDED (statements by people, kept apart from the Go and from
// anything a device did), and a CORRECTION to a recorded time (a new record; the original stays and nothing is re-run).
//
// Honest about absence: "not installed" says there is no log on this database; a failed refresh keeps the last list and says so.

type Load = { state: "loading" } | { state: "disabled" } | { state: "error"; kept: RunEventRow[] | null } | { state: "ready"; events: RunEventRow[] };

const KIND_TEXT: Record<string, string> = {
  command: "Command",
  arrival: "Cue went live",
  departure: "Cue ended",
  skip: "Not performed (skipped)",
  cut: "Cut",
  standby: "Standby called",
  response: "Department responded",
  observed: "Device reported",
  correction: "Record corrected",
  note: "Note",
};

function describe(e: RunEventRow): string {
  const cue = e.cueName ? ` “${e.cueName}”` : "";
  switch (e.kind) {
    case "command":
      return `${e.action ?? "command"}${e.reason ? `: ${e.reason}` : ""}`;
    case "arrival":
      return `${KIND_TEXT.arrival}${cue}${e.detail?.repeat === true ? " (repeat)" : ""}`;
    case "skip":
    case "cut":
      return `${KIND_TEXT[e.kind]}${cue}${e.reason ? `: ${e.reason}` : ""}`;
    case "standby":
    case "response":
      return `${KIND_TEXT[e.kind]}${cue}${e.department ? ` · ${e.department}` : ""}${e.note ? ` · ${e.note}` : ""}`;
    case "correction":
      return `${KIND_TEXT.correction}${cue}${e.reason ? `: ${e.reason}` : ""}`;
    default:
      return `${KIND_TEXT[e.kind] ?? e.kind}${cue}`;
  }
}

function Inner({ session }: { session: Session }) {
  const eventId = useEventId();
  const { timezone, timeFormat } = useEventClock();
  const canCall = useCan("live.call", session.id);
  const canControl = useCan("live.control", session.id);
  const { state } = useEventStore();
  const [load, setLoad] = useState<Load>({ state: "loading" });
  const lastGood = useRef<RunEventRow[] | null>(null);
  const [dept, setDept] = useState("");
  const [which, setWhich] = useState<"current" | "next">("next");
  const [correcting, setCorrecting] = useState<RunEventRow | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const { run } = useMutations();

  const read = useCallback(async () => {
    try {
      const res = await fetch(`/api/events/${encodeURIComponent(eventId)}/run-log?current=1&limit=60`, { cache: "no-store" });
      const j = await res.json().catch(() => null);
      if (!res.ok || !j?.ok) return setLoad({ state: "error", kept: lastGood.current });
      if (j.enabled === false) return setLoad({ state: "disabled" });
      if (!Array.isArray(j.events)) return setLoad({ state: "error", kept: lastGood.current }); // an answer that is not a log is not "an empty log"
      lastGood.current = j.events as RunEventRow[];
      setLoad({ state: "ready", events: lastGood.current });
    } catch {
      setLoad({ state: "error", kept: lastGood.current }); // a failed refresh never blanks what was already known
    }
  }, [eventId]);
  useEffect(() => {
    void read();
    const id = setInterval(read, 20_000);
    return () => clearInterval(id);
  }, [read]);

  const live = getLive(session, state as LiveState);
  const next = getNext(session, state as LiveState);
  const target = which === "current" ? live : next;
  const [factId, setFactId] = useState(() => crypto.randomUUID());
  const factKey = `fact:${factId}`;
  const factAttempt = useAttempt(factKey);

  async function sendFact(kind: "standby" | "response") {
    if (!target || (kind === "response" && dept.trim().length < 2)) return;
    const res = await run({
      key: factKey,
      label: `${kind === "standby" ? "Standby" : "Response"} for “${target.title}”`,
      url: `/api/events/${encodeURIComponent(eventId)}/run-log/facts`,
      body: { kind, programId: target.id, department: dept.trim() || undefined, factId },
      confirms: (j) => (j as { ok?: unknown } | null)?.ok === true,
      okMessage: "Recorded.",
      check: async () => {
        const r = await fetch(`/api/events/${encodeURIComponent(eventId)}/run-log?current=1&limit=60`, { cache: "no-store" });
        const j = (await r.json()) as { events?: RunEventRow[] };
        return j.events?.some((e) => e.kind === kind && e.programId === target.id && (e.department ?? "") === dept.trim()) ? "The log shows this was recorded." : "The log doesn't show it yet.";
      },
    });
    if (res.kind === "ok") {
      setFactId(crypto.randomUUID()); // the next statement is a different fact
      setNotice(res.message);
      void read();
    }
  }

  const events = load.state === "ready" ? load.events : load.state === "error" ? load.kept : null;
  const shown = events ? [...events].reverse().slice(0, 25) : [];

  return (
    <section aria-label="Run record" data-execution-log className="flex flex-col gap-3">
      <div className="flex items-center gap-2">
        <SectionLabel>Run record</SectionLabel>
        <button type="button" onClick={() => void read()} className="text-console-meta text-muted-2 underline underline-offset-2 cursor-pointer rounded focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent">
          Refresh
        </button>
      </div>
      {load.state === "disabled" && <p role="status" className="text-console-meta text-muted-2">The execution log isn&apos;t installed on this database. The show runs, but nothing is being recorded here.</p>}
      {load.state === "error" && <p role="alert" className="text-console-meta text-status-orange">Couldn&apos;t refresh the record.{load.kept ? " Showing what was last read." : ""}</p>}
      {load.state === "loading" && <p className="text-console-meta text-muted-2">Reading the record…</p>}

      {canCall && (
        <div className="flex flex-col gap-2 rounded-control border border-line-soft p-3" aria-label="Standby and response">
          <p className="text-console-meta text-muted-2">Standby and responses are what people said. They don&apos;t move the show and aren&apos;t proof that anything happened on a device.</p>
          <div className="flex flex-wrap items-center gap-2">
            <select aria-label="Which cue" value={which} onChange={(e) => setWhich(e.target.value as "current" | "next")} className="min-w-0 max-w-full rounded-control border border-line bg-card px-2 py-1 text-console-sm">
              <option value="next">Next: {next?.title ?? "none"}</option>
              <option value="current">Now: {live?.title ?? "none"}</option>
            </select>
            <Input aria-label="Department" placeholder="Department (e.g. Audio)" value={dept} onChange={(e) => setDept(e.target.value)} maxLength={80} className="max-w-[12rem]" />
            <Button size="sm" variant="secondary" disabled={!target || factAttempt?.phase === "pending" || factAttempt?.phase === "unknown"} onClick={() => sendFact("standby")}>
              Standby called
            </Button>
            <Button size="sm" variant="secondary" disabled={!target || dept.trim().length < 2 || factAttempt?.phase === "pending" || factAttempt?.phase === "unknown"} onClick={() => sendFact("response")}>
              Department responded
            </Button>
          </div>
          {factAttempt && <AttemptStatus attempt={factAttempt} />}
          {notice && !factAttempt && <p role="status" data-log-notice className="text-console-meta text-status-green">{notice}</p>}
        </div>
      )}

      {shown.length > 0 && (
        <ul className="flex flex-col gap-1 text-console-sm" aria-label="Recorded events">
          {shown.map((e) => (
            <li key={e.id} className="flex flex-wrap items-baseline gap-x-2">
              <span className="text-muted-2 tabular-nums shrink-0">{formatClockTime(e.occurredAt, { tz: timezone, format: timeFormat })}</span>
              <span className="text-primary">{describe(e)}</span>
              {e.actorName && <span className="text-muted-2">· {e.actorName}</span>}
              {canControl && (e.kind === "arrival" || e.kind === "departure") && (
                <button type="button" onClick={() => setCorrecting(e)} className="text-console-meta text-muted-2 underline underline-offset-2 cursor-pointer rounded focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent">
                  Correct time
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
      <details className="text-console-meta text-muted-2">
        <summary className="cursor-pointer text-muted rounded focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent">Live performance on this screen</summary>
        <p className="mt-1">Measured from real use on this screen. The budgets are proposed, not agreed. No data means nothing was measured yet, not that it is fast.</p>
        <ul className="mt-1 flex flex-col gap-0.5" aria-label="Live performance">
          {summarizeAll().map((m) => {
            const b = BUDGETS.find((x) => x.id === m.id)!;
            return (
              <li key={m.id}>
                {b.label}: {m.state === "no-data" ? "no data yet" : `${Math.round(m.p95!)} ms (95th percentile of ${m.n}) · ${m.state === "within" ? "within" : "OVER"} the proposed ${b.p95Ms} ms`}
              </li>
            );
          })}
        </ul>
        {DESIGN_VALUES.map((d) => (
          <p key={d} className="mt-1">{d}</p>
        ))}
      </details>
      {correcting && <CorrectionForm key={correcting.id} event={correcting} eventId={eventId} onClose={() => setCorrecting(null)} onDone={(m) => {
        setNotice(m);
        void read();
      }} />}
    </section>
  );
}

function CorrectionForm({ event, eventId, onClose, onDone }: { event: RunEventRow; eventId: string; onClose: () => void; onDone: (message: string) => void }) {
  const [value, setValue] = useState("");
  const [reason, setReason] = useState("");
  const [factId] = useState(() => crypto.randomUUID());
  const { run } = useMutations();
  const attempt = useAttempt(`correct:${factId}`);
  const stuck = attempt?.phase === "pending" || attempt?.phase === "unknown";
  const field = event.kind === "arrival" ? "actualStart" : "actualEnd";
  async function save() {
    if (stuck || !value || reason.trim().length < 3) return;
    const res = await run({
      key: `correct:${factId}`,
      label: `Correct the recorded ${field === "actualStart" ? "start" : "end"}`,
      detail: reason.trim(),
      url: `/api/events/${encodeURIComponent(eventId)}/run-log/corrections`,
      body: { correctsEventId: event.id, type: "log-correction", field, value: new Date(value).toISOString(), reason: reason.trim(), factId },
      confirms: (j) => (j as { ok?: unknown } | null)?.ok === true,
      okMessage: "Correction recorded. The original record is unchanged and nothing was re-run.",
    });
    if (res.kind === "ok") {
      onDone(res.message);
      onClose();
    }
  }
  return (
    <div role="group" aria-label="Correct a recorded time" className="flex flex-col gap-2 rounded-control border border-line p-3">
      <p className="text-console-sm text-primary">Correct the recorded {field === "actualStart" ? "start" : "end"} of “{event.cueName ?? "this cue"}”</p>
      <p className="text-console-meta text-muted-2">This adds a correction. The original record stays, the show is not moved, and no device is triggered.</p>
      <label className="flex flex-col gap-1 text-console-sm">
        Correct time
        <Input type="datetime-local" value={value} onChange={(e) => setValue(e.target.value)} readOnly={stuck} />
      </label>
      <label className="flex flex-col gap-1 text-console-sm">
        Why
        <Input value={reason} onChange={(e) => setReason(e.target.value)} maxLength={500} readOnly={stuck} />
      </label>
      {attempt && <AttemptStatus attempt={attempt} compact />}
      <div className="flex gap-2">
        <Button size="sm" onClick={save} disabled={stuck || !value || reason.trim().length < 3}>
          Record correction
        </Button>
        <Button size="sm" variant="ghost" onClick={onClose}>
          Close
        </Button>
      </div>
    </div>
  );
}

export function ExecutionLogPanel({ session }: { session: Session }) {
  return (
    <MutationProvider onApplied={() => {}}>
      <Inner session={session} />
    </MutationProvider>
  );
}
