"use client";

import { useEffect, useMemo, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Modal } from "@/components/ui/modal";
import { backTime, explainDuration, onAirEnvelope, rollup, type TimingRule, type TItem } from "@/lib/domain/timing-plan";
import { formatMinutes } from "@/lib/timing";
import { formatMinutesToLabel, parseTimeLabel } from "@/lib/schedule";

export interface TimingRow { id: string; name: string; duration: number; status: string; start_time: string | null; end_time: string | null; type: string }
type Rules = Record<string, TimingRule>;
type Load = { s: "loading" } | { s: "off" } | { s: "error" } | { s: "ready"; rules: Rules };

// Timing details for the viewed show (KF-106..112, 145): totals without double counting, the on-air window, where each length comes from, back timing from a
// chosen end, and the planned finish next to the live prediction. Read only: it describes the plan, it never edits a cue, moves a start time or touches Go.
export function TimingDialog({ eventId, open, onClose, rows, live }: { eventId: string; open: boolean; onClose: () => void; rows: TimingRow[]; live: { kind: "planned" | "projected" | "unavailable"; text: string } }) {
  const [load, setLoad] = useState<Load>({ s: "loading" });
  const [endAt, setEndAt] = useState("");
  useEffect(() => {
    if (!open) return;
    let alive = true;
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setLoad({ s: "loading" });
    fetch(`/api/events/${encodeURIComponent(eventId)}/records?kind=timing_rule`, { cache: "no-store" })
      .then((r) => r.json())
      .then((d) => {
        if (!alive) return;
        if (!d.ok) return setLoad({ s: "error" });
        if (d.enabled === false) return setLoad({ s: "off" });
        const rules: Rules = {};
        for (const rec of d.records as { data: Record<string, unknown> }[]) rules[String(rec.data.cueId)] = { role: rec.data.role as TimingRule["role"], parallelGroup: (rec.data.parallelGroup as string) ?? null, parentCueId: (rec.data.parentCueId as string) ?? null, minMinutes: (rec.data.minMinutes as number) ?? null, maxMinutes: (rec.data.maxMinutes as number) ?? null, granularity: (rec.data.granularity as TimingRule["granularity"]) ?? null };
        setLoad({ s: "ready", rules });
      })
      .catch(() => alive && setLoad({ s: "error" }));
    return () => { alive = false; };
  }, [open, eventId]);

  const rules = load.s === "ready" ? load.rules : {};
  const items: TItem[] = useMemo(() => rows.map((r) => ({ id: r.id, name: r.name, minutes: r.duration, status: r.status, rule: rules[r.id] })), [rows, load]); // eslint-disable-line react-hooks/exhaustive-deps
  const roll = useMemo(() => rollup(items), [items]);
  const starts = useMemo(() => Object.fromEntries(rows.map((r) => [r.id, parseTimeLabel(r.start_time)])), [rows]);
  const env = useMemo(() => onAirEnvelope(items, starts), [items, starts]);
  if (!open) return null;
  const endMin = parseTimeLabel(endAt.trim());
  const back = endMin !== null ? backTime(items.map((i) => ({ ...i, fixedStart: starts[i.id] ?? null })), endMin) : null;
  const m = (n: number) => formatMinutes(n);
  const ruled = rows.filter((r) => rules[r.id]);
  return (
    <Modal open onClose={onClose} title="Timing details" size="lg">
      <div className="flex flex-col gap-4" data-timing>
        <p className="text-console-meta text-muted-2">Planning only. Nothing here moves a start time, changes a length or touches the live clock or Go.</p>
        {load.s === "loading" && <p role="status" className="text-console-sm text-muted">Loading timing roles…</p>}
        {load.s === "error" && <p role="alert" className="text-console-sm text-status-red">Couldn&apos;t read timing roles. The totals below treat every cue as on air.</p>}
        {load.s === "off" && <p className="text-console-sm text-muted">Timing roles aren&apos;t enabled on this database yet. Every cue is counted as on air.</p>}
        <section aria-label="Totals" className="grid grid-cols-2 gap-2 sm:grid-cols-4">
          {([["On air", roll.onAir], ["Pre-show", roll.preShow], ["Optional", roll.optional], ["Off air (breaks)", roll.offAir]] as const).map(([label, v]) => (
            <div key={label} className="rounded-control border border-line-soft px-3 py-2"><div className="text-console-label uppercase text-muted-2">{label}</div><div className="tnum text-console-md text-primary">{m(v)}</div></div>
          ))}
        </section>
        <p className="text-console-sm text-primary">Run length counted: <strong>{m(roll.runMinutes)}</strong>{roll.notDoubleCounted > 0 ? ` (${m(roll.notDoubleCounted)} not added twice: parts inside a parent, or cues in parallel)` : ""}. Pre-show and optional cues are shown above but not added.</p>
        {roll.warnings.length > 0 && <ul className="text-console-sm text-status-orange" role="status">{roll.warnings.map((w) => <li key={w}>{w}</li>)}</ul>}
        <section aria-label="Window and finish" className="text-console-sm text-muted">
          <p>{env.envelope ? env.envelope.label : "On-air window: no on-air cue has a start time yet."} {env.unplaced.length > 0 ? `No start time: ${env.unplaced.slice(0, 5).join(", ")}${env.unplaced.length > 5 ? ` and ${env.unplaced.length - 5} more` : ""}.` : ""}</p>
          <p data-finish>Finish — <strong>{live.kind === "projected" ? "Predicted (from current drift)" : live.kind === "planned" ? "Planned (from start times and lengths)" : "Not available"}</strong>: {live.text}</p>
          <p className="text-muted-2">Planned comes from the plan; predicted only exists while the show is running and is an extrapolation, not a promise.</p>
        </section>
        <section aria-label="Back timing" className="rounded-lg border border-line-soft p-3">
          <h3 className="text-console-label uppercase tracking-wide text-muted-2">Back timing</h3>
          <label className="mt-1 flex flex-col gap-1 text-console-sm text-primary sm:max-w-xs">The show must end at<Input value={endAt} onChange={(e) => setEndAt(e.target.value)} placeholder="e.g. 5:30 PM" /></label>
          {endAt.trim() && endMin === null && <p className="mt-1 text-console-meta text-status-red" role="alert">Type a time like 5:30 PM.</p>}
          {back && (
            <div className="mt-2 text-console-sm text-muted" role="status">
              <p className="text-primary">Working back, the first cue would start at <strong>{formatMinutesToLabel(((back.startsAt % 1440) + 1440) % 1440)}</strong>. This is a proposal; nothing was changed.</p>
              {back.problems.length > 0 ? <ul className="text-status-orange">{back.problems.slice(0, 6).map((p) => <li key={p}>{p}</li>)}</ul> : <p className="text-status-green">Every fixed start time lines up.</p>}
            </div>
          )}
        </section>
        {ruled.length > 0 && (
          <section aria-label="Cues with timing roles">
            <h3 className="text-console-label uppercase tracking-wide text-muted-2">Cues with a timing role</h3>
            <ul className="mt-1 text-console-sm text-muted">
              {ruled.slice(0, 20).map((r) => { const ex = explainDuration({ id: r.id, name: r.name, minutes: r.duration, status: r.status, rule: rules[r.id] }, { parts: items.filter((i) => i.rule?.parentCueId === r.id) }); return <li key={r.id}><span className="text-primary">{r.name}</span> — {String(rules[r.id].role).replace("_", " ")}{rules[r.id].parallelGroup ? `, parallel “${rules[r.id].parallelGroup}”` : ""}{rules[r.id].parentCueId ? ", part of another cue" : ""}. {ex.text}</li>; })}
            </ul>
          </section>
        )}
        <p className="text-console-meta text-muted-2">Set a cue&apos;s role under <a className="underline" href={`/e/${eventId}/records`}>Coordinate → Timing roles</a>.</p>
        <div className="flex justify-end"><Button variant="primary" size="sm" onClick={onClose}>Done</Button></div>
      </div>
    </Modal>
  );
}
