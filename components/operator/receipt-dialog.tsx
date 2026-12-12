"use client";

import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Modal } from "@/components/ui/modal";
import type { DisplayInstance } from "@/lib/display-engine/types";

interface Reply { name: string | null; room: string | null; profile: { name: string; formatting: string } | null; receipt: { screen: string; audience: string; delivered: string[]; withheld: { field: string; why: string }[] }; basis: { plan: { status: string; version: number | null } } | null; note: string }
type Load = { s: "idle" } | { s: "loading" } | { s: "error" } | { s: "ready"; r: Reply };
const PLAN_TEXT: Record<string, string> = { "current-issue": "the current issued version", "draft-ahead": "the last issued version (the draft has changes since)", "never-issued": "the draft (nothing has been issued)", unknown: "an unknown plan (it could not be read)" };

// What a screen receives (KF-245): audience, room, fields (and the withheld ones, with why), formatting, and which plan it follows. Check it BEFORE changing a profile.
export function ReceiptDialog({ eventId, displays, open, onClose }: { eventId: string; displays: DisplayInstance[]; open: boolean; onClose: () => void }) {
  const [displayId, setDisplayId] = useState("");
  const [audience, setAudience] = useState<"public" | "backstage">("public");
  const [load, setLoad] = useState<Load>({ s: "idle" });
  useEffect(() => {
    if (!open || !displayId) return;
    let alive = true;
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setLoad({ s: "loading" });
    fetch(`/api/events/${encodeURIComponent(eventId)}/display-preview?displayId=${encodeURIComponent(displayId)}&audience=${audience}`, { cache: "no-store" })
      .then((r) => r.json().then((d) => ({ r, d })))
      .then(({ r, d }) => alive && setLoad(r.ok && d.ok ? { s: "ready", r: d } : { s: "error" }))
      .catch(() => alive && setLoad({ s: "error" }));
    return () => { alive = false; };
  }, [open, displayId, audience, eventId]);
  if (!open) return null;
  return (
    <Modal open onClose={onClose} title="What a screen receives" size="lg">
      <div className="flex flex-col gap-3" data-receipt>
        <div className="flex flex-wrap gap-3">
          <label className="flex flex-col gap-1 text-console-sm text-primary">Screen
            <select className="min-h-10 rounded-control border border-line bg-surface px-2" value={displayId} onChange={(e) => setDisplayId(e.target.value)}><option value="">Choose…</option>{displays.map((d) => <option key={d.id} value={d.id}>{d.name}{d.room ? ` · ${d.room}` : ""}</option>)}</select>
          </label>
          <label className="flex flex-col gap-1 text-console-sm text-primary">Its link is
            <select className="min-h-10 rounded-control border border-line bg-surface px-2" value={audience} onChange={(e) => setAudience(e.target.value as "public" | "backstage")}><option value="public">Public</option><option value="backstage">Backstage</option></select>
          </label>
        </div>
        {load.s === "loading" && <p className="text-console-sm text-muted" role="status">Checking…</p>}
        {load.s === "error" && <p className="text-console-sm text-status-red" role="alert">Couldn&apos;t work out what it receives. This is not &ldquo;nothing&rdquo;.</p>}
        {load.s === "ready" && (
          <div className="text-console-sm text-muted">
            <p className="text-primary">{load.r.name ?? "This screen"} · {load.r.receipt.screen.replace("-", " ")} screen · {load.r.receipt.audience} audience{load.r.room ? ` · room ${load.r.room}` : ""}</p>
            <p>Follows {load.r.basis ? PLAN_TEXT[load.r.basis.plan.status] ?? "an unknown plan" : "an unknown plan"}{load.r.basis?.plan.version ? ` (version ${load.r.basis.plan.version})` : ""}. {load.r.profile ? `Profile “${load.r.profile.name}”: ${load.r.profile.formatting}.` : "No custom profile."}</p>
            <h3 className="mt-2 text-console-label uppercase tracking-wide text-muted-2">Receives</h3>
            <p>{load.r.receipt.delivered.join(", ")}</p>
            <h3 className="mt-2 text-console-label uppercase tracking-wide text-muted-2">Never receives</h3>
            <ul>{load.r.receipt.withheld.map((w) => <li key={w.field}><span className="text-primary">{w.field}</span>: {w.why}</li>)}</ul>
            <p className="mt-2 text-console-meta text-muted-2">{load.r.note}</p>
          </div>
        )}
        <div className="flex justify-end"><Button variant="primary" size="sm" onClick={onClose}>Done</Button></div>
      </div>
    </Modal>
  );
}
