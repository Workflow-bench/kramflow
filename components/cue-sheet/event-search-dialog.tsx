"use client";

import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Modal } from "@/components/ui/modal";
import { STATE_LABEL, type EventHit } from "@/lib/event-search";

interface Reply { hits: EventHit[]; more: { archived: number; cancelled: number; deleted: number }; scopeText: string }
type Load = { s: "idle" } | { s: "loading" } | { s: "error" } | { s: "ready"; r: Reply };

// Search the whole current event (KF-074): cue numbers, show context and snippets. Older material (archived, cancelled, deleted) is kept apart and only
// shown on request. Wider (organization) search is a separate step that says plainly when it is not available.
export function EventSearchDialog({ eventId, open, onClose, canSeeDeleted, onOpenCue, onOpenDeleted }: { eventId: string; open: boolean; onClose: () => void; canSeeDeleted: boolean; onOpenCue: (sessionId: string, cueId: string) => void; onOpenDeleted: () => void }) {
  const [q, setQ] = useState("");
  const [inc, setInc] = useState({ archived: false, cancelled: false, deleted: false });
  const [load, setLoad] = useState<Load>({ s: "idle" });
  const seq = useRef(0);
  useEffect(() => {
    if (!open) return;
    const term = q.trim();
    if (!term) { setLoad({ s: "idle" }); return; } // eslint-disable-line react-hooks/set-state-in-effect
    const mine = ++seq.current;
    setLoad({ s: "loading" });
    const t = setTimeout(() => {
      const qs = new URLSearchParams({ q: term, ...(inc.archived ? { archived: "1" } : {}), ...(inc.cancelled ? { cancelled: "1" } : {}), ...(inc.deleted ? { deleted: "1" } : {}) });
      fetch(`/api/events/${encodeURIComponent(eventId)}/search?${qs}`, { cache: "no-store" })
        .then((r) => r.json().then((d) => ({ r, d })))
        .then(({ r, d }) => { if (mine === seq.current) setLoad(r.ok && d.ok ? { s: "ready", r: d } : { s: "error" }); })
        .catch(() => { if (mine === seq.current) setLoad({ s: "error" }); });
    }, 250);
    return () => clearTimeout(t);
  }, [q, inc, open, eventId]);
  if (!open) return null;
  const more = load.s === "ready" ? load.r.more : null;
  return (
    <Modal open onClose={onClose} title="Search this event" size="lg">
      <div className="flex flex-col gap-3" data-event-search>
        <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Cue number (#12), name, presenter, notes" aria-label="Search every show in this event" autoFocus />
        <p className="text-console-meta text-muted-2">{load.s === "ready" ? load.r.scopeText : "Searches every show in this event. Contact details are never searched."} Searching other events or the whole organization isn&apos;t available yet.</p>
        <div className="flex flex-wrap gap-3 text-console-sm text-primary">
          <label className="flex items-center gap-2 cursor-pointer"><input type="checkbox" checked={inc.archived} onChange={(e) => setInc({ ...inc, archived: e.target.checked })} /> Archived shows{more && !inc.archived && more.archived > 0 ? ` (${more.archived} match)` : ""}</label>
          <label className="flex items-center gap-2 cursor-pointer"><input type="checkbox" checked={inc.cancelled} onChange={(e) => setInc({ ...inc, cancelled: e.target.checked })} /> Cancelled shows{more && !inc.cancelled && more.cancelled > 0 ? ` (${more.cancelled} match)` : ""}</label>
          {canSeeDeleted && <label className="flex items-center gap-2 cursor-pointer"><input type="checkbox" checked={inc.deleted} onChange={(e) => setInc({ ...inc, deleted: e.target.checked })} /> Deleted cues{more && !inc.deleted && more.deleted > 0 ? ` (${more.deleted} match)` : ""}</label>}
        </div>
        <div aria-live="polite">
          {load.s === "loading" && <p className="text-console-sm text-muted">Searching…</p>}
          {load.s === "error" && <p role="alert" className="text-console-sm text-status-red">Couldn&apos;t search. This is not &ldquo;no results&rdquo;. Try again.</p>}
          {load.s === "ready" && load.r.hits.length === 0 && <p className="text-console-sm text-muted">No matches in active shows.</p>}
        </div>
        {load.s === "ready" && load.r.hits.length > 0 && (
          <ul className="flex max-h-[50vh] flex-col gap-1 overflow-auto">
            {load.r.hits.map((h) => (
              <li key={`${h.state}-${h.id}`} className="rounded-control border border-line-soft px-3 py-2">
                <div className="flex flex-wrap items-center gap-2">
                  {h.number !== null && <span className="tnum text-console-meta text-muted-2">#{h.number}</span>}
                  <span className="text-console-sm text-primary [overflow-wrap:anywhere]">{h.name}</span>
                  <span className="text-console-meta text-muted-2">{h.showLabel}</span>
                  <span className={`text-console-label uppercase ${h.state === "active" ? "text-status-green" : "text-status-orange"}`}>{STATE_LABEL[h.state]}</span>
                  <span className="ml-auto">
                    {h.state === "deleted" ? <Button size="sm" variant="secondary" onClick={() => { onClose(); onOpenDeleted(); }}>Open Deleted cues</Button> : h.sessionId ? <Button size="sm" variant="secondary" onClick={() => { onClose(); onOpenCue(h.sessionId!, h.id); }}>Go to cue</Button> : null}
                  </span>
                </div>
                {h.fields.filter((f) => !f.onRow).map((f) => (
                  <p key={f.label} className="text-console-meta text-muted [overflow-wrap:anywhere]"><span className="text-muted-2">{f.label}: </span>{f.snippet.before}<mark className="bg-accent/25 text-primary">{f.snippet.match}</mark>{f.snippet.after}</p>
                ))}
              </li>
            ))}
          </ul>
        )}
        <div className="flex justify-end"><Button variant="primary" size="sm" onClick={onClose}>Done</Button></div>
      </div>
    </Modal>
  );
}
