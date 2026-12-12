import { StrictMode, useState } from "react";
import { createRoot } from "react-dom/client";
import { ToastProvider } from "@/components/ui/toast";
import { RunBasisCard } from "@/components/operator/run-basis-card";
import { AmendmentApproval } from "@/components/cue-sheet/amendment-approval";
import { AcknowledgementPanel } from "@/components/cue-sheet/acknowledgement-panel";
import { SessionLifecycleDialog } from "@/components/cue-sheet/session-lifecycle-dialog";
import { CueCancelDialog } from "@/components/cue-sheet/cue-cancel-dialog";
import { MutationProvider } from "@/components/cue-sheet/mutation-context";
import { SaveRehearsal } from "@/components/rehearsal/save-rehearsal";
import { DataOwnershipPanel } from "@/components/forms/data-ownership-panel";

// Mounts the real Batch 1 components with fetch replaced by a scripted fixture: no server, no database.
type Hit = { method: string; url: string; body: unknown };
const w = window as unknown as { __release: (ok: boolean) => void; __cfg: { c: string; ownerRequired?: boolean; fail?: string; scenario?: string; strict?: boolean; mode?: "reject" | "hang" | "hangbody" | "release"; saved?: boolean }; __hits: Hit[]; __done: string[] };
w.__hits = [];
w.__done = [];

const REVIEW = {
  identical: false,
  critical: true,
  reasons: ["The cue on air changes its duration", "A cue in the next three moves"],
  affectedCues: [{ id: "c1", name: "Keynote: opening remarks", sessionId: "s1", kinds: ["duration"], inLiveWindow: true }],
  roles: ["Stage manager", "Audio"],
  outputs: ["Green room", "Confidence"],
  counts: { added: 0, removed: 0, moved: 1, changed: 1, consequential: 2, minor: 0 },
};
const json = (status: number, body: unknown) => Promise.resolve(new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } }));
const ACK = {
  ok: true,
  latest: { id: "i3", versionNumber: 3 },
  mine: {
    status: { kind: "reack-needed", version: 3, ackedVersion: 2, consequential: 2 },
    wording: "Version 3 changes things that matter to you since version 2. Please read and acknowledge it again.",
    context: { from: 2, to: 3, consequential: 2, changes: ["Keynote starts 10 minutes later", "Interval is shorter by 5 minutes"] },
  },
  recipients: [
    { userId: "u2", name: "Ravi", role: "editor", status: { kind: "acknowledged", version: 3, at: null }, wording: "Acknowledged version 3" },
    { userId: "u3", name: "Mina", role: "viewer", status: { kind: "delivered", version: 3 }, wording: "Delivered, not yet opened" },
  ],
};
window.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
  const url = String(input);
  const method = init?.method ?? "GET";
  w.__hits.push({ method, url, body: init?.body ? JSON.parse(String(init.body)) : null });
  if (url.endsWith("/runs")) {
    return json(200, {
      ok: true,
      enabled: true,
      run: { id: "r1", basis: { kind: "issue", issueId: "i2", versionNumber: 2, contentHash: "a".repeat(64) }, startedAt: "2026-10-26T10:00:00Z" },
      drift: { identical: false, review: REVIEW },
      outputs: { note: "The output screens show the current plan, not version 2." },
    });
  }
  if (url.includes("/rehearsals")) {
    if (method === "GET") return json(200, { ok: true, enabled: true, rehearsals: w.__cfg.saved ? [{ runId: (w.__hits.find((x) => x.method === "POST")?.body as { runId?: string } | undefined)?.runId ?? "none", showId: "s1", name: "x" }] : [] });
    if (w.__cfg.mode === "reject") return Promise.reject(new TypeError("fixture dropped answer"));
    if (w.__cfg.fail) return json(501, { ok: false, code: "disabled", error: w.__cfg.fail });
    return json(201, { ok: true, created: true, eventsRecorded: true });
  }
  if (url.endsWith("/acknowledgements")) return json(200, ACK);
  if (url.includes("/acknowledge")) return json(200, { ok: true });
  if (url.includes("/archive") || url.includes("/cancel")) {
    // Scripted transport for the lifecycle tests (R2): drop the answer at once, never answer, headers without a body, or wait
    // until the test releases it (so a success can arrive at a chosen moment, before or after the deadline).
    if (w.__cfg.mode === "reject") return Promise.reject(new TypeError("fixture dropped answer"));
    if (w.__cfg.mode === "hang") return new Promise<Response>(() => {});
    if (w.__cfg.mode === "hangbody") return Promise.resolve(new Response(new ReadableStream({ start() {} }), { status: 200 }));
    if (w.__cfg.mode === "release") return new Promise<Response>((resolve) => (w.__release = (ok) => resolve(new Response(JSON.stringify({ ok }), { status: ok ? 200 : 409 }))));
    if (w.__cfg.fail) return json(409, { ok: false, error: w.__cfg.fail });
    return json(200, { ok: true });
  }
  return json(404, { ok: false });
}) as typeof fetch;

function App() {
  const c = w.__cfg.c;
  const [open, setOpen] = useState(true);
  const [alive, setAlive] = useState(true);
  if (c === "life") {
    // A real unmount of the whole provider subtree, to prove nothing from an old request touches a page that is gone.
    return (
      <>
        <button onClick={() => setAlive(false)}>Unmount page</button>
        {alive ? (
          <MutationProvider onApplied={() => w.__done.push("applied")}>
            <CueCancelDialog cueName="Keynote" cueId="p1" version={1} sessionId="s1" eventId="event-1" onClose={() => w.__done.push("close")} onDone={() => w.__done.push("done")} />
          </MutationProvider>
        ) : (
          <p>page gone</p>
        )}
      </>
    );
  }
  if (c === "run-basis") return <RunBasisCard />;
  if (c === "approval") return <AmendmentApproval review={REVIEW} ownerRequired={!!w.__cfg.ownerRequired} busy={false} onApprove={(n) => w.__done.push(`approve:${n}`)} onCancel={() => w.__done.push("cancel")} />;
  if (c === "ack") return <AcknowledgementPanel eventId="event-1" refreshKey={0} />;
  if (c === "archive" || c === "cancel-show")
    return open ? (
      <SessionLifecycleDialog open action={c === "archive" ? "archive" : "cancel"} sessionId="s1" sessionName="Day 1 • Morning" eventId="event-1" onClose={() => (w.__done.push("close"), setOpen(false))} onDone={(m) => (w.__done.push(`done:${m}`), setOpen(false))} />
    ) : (
      <p>closed</p>
    );
  if (c === "cue-cancel") return open ? <CueCancelDialog cueName="Keynote" cueId="p1" version={1} sessionId="s1" eventId="event-1" onClose={() => (w.__done.push("close"), setOpen(false))} onDone={() => (w.__done.push("done"), setOpen(false))} /> : <p>closed</p>;
  if (c === "ownership") return <DataOwnershipPanel />;
  if (c === "save-rehearsal") return <SaveRehearsal eventId="event-1" showId="s1" defaultName="Day 1 AM rehearsal" passes={[{ programId: "p1", startedAt: "2026-10-26T10:00:00Z", endedAt: "2026-10-26T10:06:00Z" }]} />;
  return null;
}
const tree = (
  <ToastProvider>
    {w.__cfg.c === "life" ? (
      <App />
    ) : (
      <MutationProvider onApplied={() => w.__done.push("applied")}>
        <div style={{ padding: 16, maxWidth: 560 }}>
          <App />
        </div>
      </MutationProvider>
    )}
  </ToastProvider>
);
createRoot(document.getElementById("root")!).render(w.__cfg.strict ? <StrictMode>{tree}</StrictMode> : tree);
