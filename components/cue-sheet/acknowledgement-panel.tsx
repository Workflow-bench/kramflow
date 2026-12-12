"use client";

import { useCallback, useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { ackWording, type AckStatus } from "@/lib/plan/acknowledgement";

// Inventory KF-120/KF-121: this person's acknowledgement of the latest issued version, with what changed since the one
// they last acknowledged when it needs doing again. Owners and editors also see where each member stands.

interface Mine {
  status: AckStatus;
  wording: string;
  context: { from: number; to: number; consequential: number; changes: string[] } | null;
}
interface Recipient {
  userId: string;
  name: string;
  role: string;
  status: AckStatus;
  wording: string;
}
type Load = { state: "loading" } | { state: "ready"; version: number | null; mine: Mine; recipients?: Recipient[]; issueId: string | null } | { state: "disabled" } | { state: "error" };

export function AcknowledgementPanel({ eventId, refreshKey }: { eventId: string; refreshKey: number }) {
  const [load, setLoad] = useState<Load>({ state: "loading" });
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  const read = useCallback(async () => {
    try {
      const res = await fetch(`/api/events/${encodeURIComponent(eventId)}/acknowledgements`, { cache: "no-store" });
      const b = await res.json().catch(() => null);
      if (res.status === 501) return setLoad({ state: "disabled" });
      if (!res.ok || !b?.ok) return setLoad({ state: "error" });
      setLoad({ state: "ready", version: b.latest?.versionNumber ?? null, issueId: b.latest?.id ?? null, mine: b.mine, recipients: b.recipients });
    } catch {
      setLoad({ state: "error" });
    }
  }, [eventId]);
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void read();
  }, [read, refreshKey]);

  async function send(issueId: string, state: "opened" | "acknowledged") {
    setBusy(true);
    setProblem(null);
    try {
      const res = await fetch(`/api/events/${encodeURIComponent(eventId)}/issues/${issueId}/acknowledge`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ state }) });
      const b = await res.json().catch(() => null);
      if (!res.ok || !b?.ok) setProblem(b?.error ?? "Couldn't record that. Try again.");
      else await read();
    } catch {
      setProblem("Couldn't reach the server. Nothing was recorded.");
    } finally {
      setBusy(false);
    }
  }

  if (load.state === "loading") return null;
  if (load.state === "disabled") return null; // issued versions / acknowledgements are not switched on: the page already says so
  if (load.state === "error") return <p className="text-console-meta text-muted-2">Couldn&apos;t load acknowledgements.</p>;
  if (load.version === null || !load.issueId) return null;
  const { mine } = load;
  const needs = mine.status.kind === "reack-needed" || mine.status.kind === "not-delivered" || mine.status.kind === "delivered" || mine.status.kind === "opened";
  return (
    <section aria-labelledby="ack-heading" data-acknowledgement className="flex flex-col gap-2 rounded-panel border border-line-soft p-4">
      <h2 id="ack-heading" className="text-console-md text-primary">
        Your acknowledgement
      </h2>
      <p role="status" className="text-console-sm text-muted">
        {mine.wording || ackWording(mine.status)}
      </p>
      {mine.context && mine.context.changes.length > 0 && (
        <div data-ack-context className="text-console-meta text-muted">
          <p>
            What changed from version {mine.context.from} to version {mine.context.to}:
          </p>
          <ul className="list-disc pl-5">
            {mine.context.changes.map((c) => (
              <li key={c}>{c}</li>
            ))}
          </ul>
        </div>
      )}
      {needs && (
        <div className="flex gap-2 flex-wrap">
          {(mine.status.kind === "delivered" || mine.status.kind === "not-delivered") && (
            <Button variant="secondary" size="sm" onClick={() => send(load.issueId!, "opened")} disabled={busy}>
              Mark as opened
            </Button>
          )}
          <Button variant="primary" size="sm" onClick={() => send(load.issueId!, "acknowledged")} disabled={busy}>
            I have read version {load.version} and understand it
          </Button>
        </div>
      )}
      {problem && <p role="alert" className="text-console-meta text-status-orange">{problem}</p>}
      {load.recipients && (
        <details className="mt-1">
          <summary className="text-console-sm text-primary cursor-pointer">Who has acknowledged version {load.version}</summary>
          <ul className="mt-2 flex flex-col gap-1">
            {load.recipients.map((r) => (
              <li key={r.userId} className="text-console-meta text-muted">
                <span className="text-primary">{r.name}</span> ({r.role}): {r.wording}
              </li>
            ))}
          </ul>
        </details>
      )}
    </section>
  );
}
