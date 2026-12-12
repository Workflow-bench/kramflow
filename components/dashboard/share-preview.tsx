"use client";

import { useEffect, useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Modal } from "@/components/ui/modal";

// What a recipient of ONE share link would receive, screen by screen, before the link is shared (KF-237). Comes from the server's own projection.
interface Screen { type: string; label: string; included: string[]; withheld: { field: string; reason: string }[]; contactsDelivered: boolean; sample: Record<string, unknown>[] }
type State = { kind: "loading" } | { kind: "error"; message: string } | { kind: "ready"; audience: string; screens: Screen[] };

export function SharePreview({ linkId, label, onClose }: { linkId: string | null; label: string; onClose: () => void }) {
  const [state, setState] = useState<{ id: string; s: State } | null>(null);
  useEffect(() => {
    if (!linkId) return;
    let live = true;
    fetch(`/api/share-links/${encodeURIComponent(linkId)}/preview`, { cache: "no-store" })
      .then(async (r) => ({ ok: r.ok, body: await r.json().catch(() => null) }))
      .then(({ ok, body }) => live && setState({ id: linkId, s: ok && body?.screens ? { kind: "ready", audience: body.audience, screens: body.screens } : { kind: "error", message: body?.error ?? "Couldn't build the preview." } }))
      .catch(() => live && setState({ id: linkId, s: { kind: "error", message: "Couldn't reach the server, so nothing can be previewed." } }));
    return () => { live = false; };
  }, [linkId]);
  const cur = state && state.id === linkId ? state.s : { kind: "loading" as const };
  return (
    <Modal open={!!linkId} onClose={onClose} title={`What “${label}” shows`} size="xl">
      <div className="flex flex-col gap-4" data-share-preview>
        {cur.kind === "loading" && <p role="status" className="text-console-meta text-muted-2">Building the preview from the real plan…</p>}
        {cur.kind === "error" && <p role="alert" className="text-console-meta text-status-red">{cur.message}</p>}
        {cur.kind === "ready" && (
          <>
            <p className="text-console-meta text-muted-2">This is what the server sends to someone who opens this link, per screen. {cur.audience === "backstage" ? "This is a backstage link." : "This is a normal link: no phone numbers on any screen."} Operator notes, team assignments and the control lease are never sent.</p>
            {cur.screens.map((sc) => (
              <section key={sc.type} aria-label={`${sc.label} screen`} className="rounded-panel border border-line-soft px-4 py-3 flex flex-col gap-2" data-screen={sc.type}>
                <div className="flex items-center gap-2 flex-wrap">
                  <h3 className="text-console-sm font-medium text-primary">{sc.label}</h3>
                  <Badge tone={sc.contactsDelivered ? "orange" : "muted"}>{sc.contactsDelivered ? "includes phone numbers" : "no phone numbers"}</Badge>
                </div>
                <p className="text-console-meta text-muted-2"><strong className="text-muted">Receives:</strong> {sc.included.join(", ")}</p>
                <details>
                  <summary className="cursor-pointer text-console-meta text-muted">Not sent ({sc.withheld.length})</summary>
                  <ul className="mt-1 text-console-meta text-muted-2 flex flex-col gap-0.5">{sc.withheld.map((w) => (<li key={w.field}><span className="text-muted">{w.field}</span>: {w.reason}</li>))}</ul>
                </details>
                {sc.sample.length > 0 && (
                  <pre className="overflow-x-auto rounded-control bg-background border border-line px-3 py-2 text-console-meta text-muted whitespace-pre-wrap break-words">{JSON.stringify(sc.sample[0], null, 2)}</pre>
                )}
              </section>
            ))}
          </>
        )}
        <div className="flex justify-end"><Button variant="primary" onClick={onClose}>Close</Button></div>
      </div>
    </Modal>
  );
}
