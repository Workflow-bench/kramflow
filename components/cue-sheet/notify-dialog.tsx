"use client";

import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { AttemptsFor, useMutations } from "@/components/cue-sheet/mutation-context";
import { BlastRadiusView } from "@/components/insight/blast-radius-view";
import { blastRadius } from "@/lib/insight/blast-radius";
import type { Session } from "@/lib/types";
import { WhyDisabled } from "@/components/ui/why-disabled";
import { useDirtyClose } from "@/components/ui/dirty-close";
import { Modal } from "@/components/ui/modal";
import { Textarea } from "@/components/ui/textarea";

interface Recipient { userId: string | null; label: string; via: string; outcomeLabel: string; outcome: { state: string; reason: string } }
interface Preview { impact: { departments: { department: string; requirements: { id: string; title: string; owner: string | null; criticality: string }[] }[]; people?: { userId: string | null; label: string; via: string }[] }; recipients: Recipient[]; requirements?: { id: string; title: string; kind: "person" | "role" | "resource" | "media" | "space" | "document"; removedAt: string | null }[] }
type Step = { s: "compose" } | { s: "checking" } | { s: "preview"; p: Preview } | { s: "sending" } | { s: "done"; text: string } | { s: "error"; text: string };

// Tell the people a change reaches (KF-125, 126, 127, 171). Two steps: see who is affected and what would happen to each message; then send. In-app only: it
// never claims anyone read or heard it.
export function NotifyDialog({ eventId, cueIds, label, sessions = [], onClose }: { eventId: string; cueIds: string[] | null; label: string; /** The plan as the page shows it, for the timing part of the preview. */ sessions?: readonly Session[]; onClose: () => void }) {
  const [title, setTitle] = useState("");
  const [body, setBody] = useState("");
  const [priority, setPriority] = useState<"low" | "normal" | "urgent">("normal");
  const [step, setStep] = useState<Step>({ s: "compose" });
  const { run } = useMutations();
  const { requestClose, guard } = useDirtyClose((title.trim() !== "" || body.trim() !== "") && step.s !== "done" && step.s !== "sending", onClose);
  useEffect(() => { setStep({ s: "compose" }); setTitle(""); setBody(""); }, [cueIds]); // eslint-disable-line react-hooks/set-state-in-effect
  if (!cueIds) return null;
  const post = (confirm: boolean) => fetch(`/api/events/${encodeURIComponent(eventId)}/notifications`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ cueIds, title, body: body || undefined, priority, confirm }), signal: AbortSignal.timeout(15_000) }).then((r) => r.json().then((d) => ({ r, d })));
  const check = async () => {
    setStep({ s: "checking" });
    try { const { r, d } = await post(false); setStep(r.ok && d.ok ? { s: "preview", p: d } : { s: "error", text: d.error ?? "Couldn't work out who is affected." }); } catch { setStep({ s: "error", text: "Couldn't reach the server, or it didn't answer in time. This was only a preview: nothing was sent." }); }
  };
  // Sending goes through the shared bounded lifecycle (R1 F5): the recipients and text are frozen when it starts, a lost or unreadable answer is UNKNOWN (messages may already be
  // saved), and nothing is sent again automatically. Sending twice would message people twice, so there is no replay.
  const send = async () => {
    setStep({ s: "sending" });
    let sent = 0;
    const res = await run({ key: `notify:${cueIds.join(",")}`, label: `Tell affected people: ${label}`, url: `/api/events/${encodeURIComponent(eventId)}/notifications`, method: "POST", body: { cueIds, title, body: body || undefined, priority, confirm: true }, okMessage: "Sent.", confirms: (j) => { const ok = !!j && (j as { ok?: unknown }).ok === true; if (ok) sent = Number((j as { sent?: unknown }).sent ?? 0); return ok; }, stopWarning: "People may already have been told. Look at the Notifications list before sending again." });
    if (res.kind === "ok") setStep({ s: "done", text: `${sent} message${sent === 1 ? "" : "s"} saved in the app. People without an account were not messaged: tell them another way.` });
    else setStep({ s: "error", text: res.kind === "unknown" ? `${res.message} Some people may already have been told. It is listed on the page as waiting.` : res.message });
  };
  return (
    <>
    <Modal open onClose={requestClose} title={`Tell affected people: ${label}`} size="md">
      <div className="flex flex-col gap-3" data-notify-dialog>
        <label className="flex flex-col gap-1 text-console-sm text-primary">Subject<Input value={title} maxLength={120} onChange={(e) => { setTitle(e.target.value); setStep({ s: "compose" }); }} /></label>
        <label className="flex flex-col gap-1 text-console-sm text-primary">Message (optional)<Textarea rows={2} maxLength={600} value={body} onChange={(e) => setBody(e.target.value)} /></label>
        <label className="flex flex-col gap-1 text-console-sm text-primary">Priority
          <select className="min-h-10 rounded-control border border-line bg-surface px-2 text-console-sm" value={priority} onChange={(e) => { setPriority(e.target.value as typeof priority); setStep({ s: "compose" }); }}>
            <option value="low">Low</option><option value="normal">Normal (held during their quiet hours)</option><option value="urgent">Urgent (ignores quiet hours)</option>
          </select>
        </label>
        <AttemptsFor prefix="notify:" />
        {step.s === "preview" && (
          <div role="status" className="text-console-sm text-muted" data-notify-preview>
            <p className="text-primary">{step.p.impact.departments.map((d) => `${d.department} (${d.requirements.length})`).join(", ") || "No requirements reach these cues."}</p>
            <ul className="mt-1">{step.p.recipients.map((r, i) => <li key={i}>{r.label} — {r.outcomeLabel}: {r.outcome.reason}</li>)}</ul>
            {step.p.recipients.length === 0 && <p>Nobody is assigned or owns a requirement here.</p>}
            <BlastRadiusView b={blastRadius({ cueIds, sessions, impact: { departments: step.p.impact.departments, people: step.p.impact.people ?? step.p.recipients.map((r) => ({ userId: r.userId ?? null, label: r.label, via: "recorded requirement" })) }, requirements: step.p.requirements ?? [], acknowledgedNow: null, readinessKnown: Array.isArray(step.p.requirements) })} />
          </div>
        )}
        {step.s === "done" && <p className="text-console-sm text-status-green" role="status">{step.text}</p>}
        {step.s === "error" && <p className="text-console-sm text-status-red" role="alert">{step.text}</p>}
        <p className="text-console-meta text-muted-2">In-app only. Nothing is emailed or texted, and the app can&apos;t tell whether anyone read it.</p>
        <WhyDisabled id="why-notify" text={step.s === "preview" && step.p.recipients.every((r) => !r.userId) ? "Send is unavailable: nobody affected has an account, so nobody could be messaged in the app. Next: tell them another way." : (step.s === "compose" || step.s === "error") && !title.trim() ? "See who is affected is unavailable: add a subject first." : null} />
        <div className="flex justify-end gap-2">
          <Button variant="ghost" size="sm" onClick={requestClose}>{step.s === "done" ? "Close" : "Cancel"}</Button>
          {(step.s === "compose" || step.s === "error" || step.s === "checking") && <Button variant="primary" size="sm" disabled={!title.trim() || step.s === "checking"} aria-describedby="why-notify" onClick={() => void check()}>{step.s === "checking" ? "Checking…" : "See who is affected"}</Button>}
          {(step.s === "preview" || step.s === "sending") && <Button variant="primary" size="sm" disabled={step.s === "sending" || (step.s === "preview" && step.p.recipients.every((r) => !r.userId))} aria-describedby="why-notify" onClick={() => void send()}>{step.s === "sending" ? "Sending…" : "Send in the app"}</Button>}
        </div>
      </div>
    </Modal>
    {guard}
    </>
  );
}
