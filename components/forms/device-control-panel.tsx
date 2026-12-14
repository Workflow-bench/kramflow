"use client";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { FormField } from "@/components/ui/form-field";
import { Modal } from "@/components/ui/modal";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { WhyDisabled } from "@/components/ui/why-disabled";
import { GroupHeading, SectionHeader } from "@/components/ui/section-header";
import { Disclosure } from "@/components/ui/disclosure";
import { LoadingState } from "@/components/ui/loading-state";
import { ErrorState } from "@/components/ui/error-state";
import { Checkbox } from "@/components/ui/checkbox";
import { Badge } from "@/components/ui/badge";
import { AttemptsFor, MutationScope } from "@/components/cue-sheet/mutation-context";
import { destinationById, destinationHref } from "@/lib/nav/destinations";
import { useEventClock } from "@/lib/event-context";
import { untrustedWords } from "@/lib/integrations/control-clock";
import { CONTROL_ACTIONS } from "@/lib/integrations/control-shared";
import { formatWhen, STATE_WORDS, type PairingView } from "@/lib/integrations/control-contract";
import { DEVCTL_PREFIX, type DeviceControlApi } from "@/components/forms/use-device-control";

// Device control (KF-316, 318, 319, 320), Settings 08. EXTERNAL CONTROL IS OFF: no device, webhook, Companion or Stream Deck can run a cue, whatever is set here. This screen records what a controller INTENDS (an intent for one show, run and issued
// version, with an expiry), lets an authorised controller end it at once (emergency disarm), and prepares one-time pairing codes for a future local adapter. Every state is read back from the server; if it can't be read, nothing is shown as armed,
// paired or disarmed. A request, an acceptance, a send, a device acknowledgement and an observed effect are different things and are never shown as one "success".

/** Notices that must stay on the page whichever Settings section is open: a request with no confirmed answer, and the access-withdrawn warning. */
export function DeviceControlNotices({ d }: { d: DeviceControlApi }) {
  return (
    <div data-devctl-notices className="mb-4 flex flex-col gap-2 empty:hidden">
      <MutationScope value={d.mutations}><AttemptsFor prefix={DEVCTL_PREFIX} /></MutationScope>
      {d.denial && <p role="status" className="rounded-panel border border-status-orange/30 bg-card px-fit-4 py-3 text-console-sm text-status-orange" data-devctl-denial>{d.denial}</p>}
      {d.areaWarn && <p role="status" className="rounded-panel border border-status-orange/30 bg-card px-fit-4 py-3 text-console-sm text-status-orange" data-devctl-area-warn>{d.areaWarn}</p>}
    </div>
  );
}

const STAGES = [
  ["requested", "Asked for", "A person asked for it in KramFlow."],
  ["accepted", "Accepted by KramFlow", "KramFlow's own checks passed."],
  ["sent", "Sent to the device", "KramFlow handed it to the adapter."],
  ["device_acknowledged", "The device said it received it", "Only the device can say this."],
  ["observed", "The effect was observed", "Only something that saw the effect can say this."],
  ["unknown", "Outcome unknown", "Sent, but nothing answered in time. Check the room."],
] as const;
const LABEL: Record<string, string> = { next: "Next", hold: "Hold", resume: "Resume", start: "Start" };

export function DeviceControlPanel({ d, eventId }: { d: DeviceControlApi; eventId: string }) {
  const tz = useEventClock().timezone;
  const runHref = destinationHref(eventId, destinationById("run"));
  const when = (ms: number) => formatWhen(ms, tz);
  const v = d.view;
  const st = v && v.state.enabled && v.state.ok ? v.state : null;
  const arming = st?.arming ?? null;
  const trust = d.trust;
  const live = !!arming && arming.disarmedAtMs === null && st?.status.armed === true;
  const expired = live && trust.ok && trust.nowMs >= arming!.expiresAtMs;
  const timeLost = live && !trust.ok;
  const unknownRun = !!arming && arming.disarmedAtMs === null && st?.status.armed === null;
  const boundary = d.load === "failed" && (d.failure?.kind === "denied" || d.failure?.kind === "missing");
  // The kill switch is for the person with live control. It needs no good read, no chosen commands and no matching run, so it stays reachable through a failed or hung read; it is hidden only when this account is known to lack the permission or access is gone.
  const showKill = !boundary && !d.intentDenied && (v ? v.capabilities.disarm : true);

  const status = (
    <div className="flex flex-col gap-2">
      <SectionHeader title="Device control" description="Record what a controller intends and end it at once. This page does not control the show." />
      {v && v.controlEnabled
        ? <div role="alert" className="rounded-panel border border-status-orange/30 bg-card px-fit-4 py-3 text-console-sm text-primary" data-control-unexpected><p className="font-semibold">The server reports device control as ON.</p><p className="mt-1 text-muted">This screen was built for control being OFF and can&apos;t confirm what is enabled. Do not rely on this page. Use the Run screen.</p></div>
        : <div role="status" className="rounded-panel border border-line bg-card px-fit-4 py-3 text-console-sm text-primary" data-control-off={v ? "confirmed" : "unconfirmed"}>
            <p className="flex flex-wrap items-center gap-2 font-medium"><Badge tone="red" dot>Off</Badge>{v ? "Device control is OFF." : "Device control is OFF by design, as far as this page can tell."}</p>
            <p className="mt-1 text-muted">No device, webhook, Companion or Stream Deck can run a cue, hold or start a show from here. Anything recorded on this screen is an intent only; it does not send anything. {v ? "" : "This has not been confirmed by a read yet. "}</p>
          </div>}
      <div className="flex flex-wrap items-center gap-2 text-console-meta text-muted-2">
        <Button size="sm" variant="secondary" onClick={d.refresh} loading={d.busy}>Read again</Button>
        <span data-devctl-read-time>{d.capturedAt && v ? `State read ${new Date(d.capturedAt).toLocaleTimeString()}${d.stale ? " (the last read failed)" : ""}.` : d.load === "loading" ? "Reading…" : "Not read."}</span>
        <a className="min-h-8 inline-flex items-center text-console-sm text-primary underline [@media(pointer:coarse)]:min-h-11" href={runHref} data-run-fallback>Open the Run screen</a>
      </div>
      <p role="status" aria-live="polite" className={`text-console-sm ${d.note ? (d.note.ok ? "text-status-green" : "text-status-red") : "sr-only"}`} data-devctl-note>{d.note?.text ?? ""}</p>
      <p className="max-w-prose text-console-meta text-muted-2">The Run screen is where Next, Hold and Resume are done by hand. It needs no arming and no pairing, but it needs your own access and the show&apos;s control, so it is not guaranteed in every situation.</p>
    </div>
  );

  if (d.load === "loading") return <div className="flex flex-col gap-4" data-device-control data-load="loading">{status}<div data-read-loading><LoadingState title="Loading the device-control state…" className="items-start px-0 py-3 text-left" /></div>{showKill && <Kill d={d} />}</div>;
  if (boundary) return <div className="flex flex-col gap-4" data-device-control data-load="refused">{status}<p role="alert" className="rounded-panel border border-status-red/30 bg-status-red/5 px-4 py-3 text-console-sm text-primary" data-devctl-refused>{d.failure?.message} You can still use the Run screen if you have access.</p></div>;
  if (d.load === "failed") {
    return (
      <div className="flex flex-col gap-4" data-device-control data-load="failed">
        {status}
        <div data-devctl-read-error>
          <ErrorState
            title="Couldn't read the device-control state."
            body={`${d.failure?.message ?? ""} Don't assume anything is armed, paired or disarmed. That is not the same as "nothing is armed".`.trim()}
            onRetry={d.busy ? undefined : d.refresh}
            retryLabel="Try again"
            className="items-start py-5 text-left"
          />
        </div>
        {showKill && <Kill d={d} />}
        <Pairing d={d} when={when} eventId={eventId} />
      </div>
    );
  }

  return (
    <div className="flex min-w-0 flex-col gap-5 [&_p]:[overflow-wrap:anywhere]" data-device-control data-load="ready">
      {status}
      {d.stale && v && <p role="alert" className="rounded-panel border border-status-orange/30 bg-card px-fit-4 py-3 text-console-sm text-status-orange" data-stale>{d.stale} <button type="button" className="cursor-pointer underline underline-offset-2" onClick={d.refresh}>Read again</button></p>}

      <section aria-label="Current intent" className="flex flex-col gap-2" data-control-state>
        <GroupHeading>Current intent</GroupHeading>
        {d.intentDenied && <p className="rounded-panel border border-line bg-card px-fit-4 py-3 text-console-sm text-muted" data-intent-denied>Seeing or changing the recorded intent needs the permission to control the show, which this account doesn&apos;t have. Pairing preparation below has its own permission.</p>}
        {v && !v.state.enabled && <p className="text-console-sm text-muted" data-not-installed>Device control isn&apos;t installed on this database, so nothing can be armed. That is not an outage and nothing is wrong with your event.</p>}
        {v && v.state.enabled && !v.state.ok && <p role="alert" className="text-console-sm text-status-red">The arming record couldn&apos;t be read. It is not shown as armed or as disarmed.</p>}
        {st && (
          <p className="text-console-sm text-primary" data-armed={d.stale ? "unknown" : unknownRun || timeLost ? "unknown" : live && !expired ? "yes" : "no"}>
            {d.stale && live ? "An intent was recorded at the last read. It is not known whether it still is." : unknownRun ? `An intent is recorded, but ${st.status.why}` : timeLost ? `An intent was recorded at the last read. Whether it has expired since can't be checked: ${untrustedWords((trust as { why: "stale" | "wall-clock-changed" | "monotonic-went-backwards" }).why)} Read again.` : live && !expired ? "An intent is recorded (not active: external control is off)." : expired ? "The intent has expired. Record it again if you still need it." : st.status.why}
          </p>
        )}
        {arming && (
          <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5 text-console-meta text-muted-2" data-intent-detail>
            <dt>Commands</dt><dd>{arming.commands.map((c) => LABEL[c] ?? c).join(", ")}</dd>
            <dt>Show</dt><dd>{arming.showId ?? "not recorded"}</dd>
            <dt>Run</dt><dd>{arming.runId.slice(0, 8)}…, issued version {arming.issueVersion}</dd>
            <dt>{arming.disarmedAtMs ? "Ended" : "Expires"}</dt><dd>{when(arming.disarmedAtMs ?? arming.expiresAtMs)}{arming.disarmReason === "replaced" ? " (replaced by a newer intent)" : arming.disarmReason === "disarm" ? " (disarmed)" : ""}</dd>
          </dl>
        )}
        {v && <p className="text-console-meta text-muted-2" data-run-line>Running show: {v.run ? `run ${v.run.runId.slice(0, 8)}…, issued version ${v.run.issueVersion}` : v.runReadable ? "none from an issued version" : "couldn't be read (not the same as none)"}. A changed run or issued version ends an intent.</p>}
        {showKill && <Kill d={d} />}
      </section>

      {!d.intentDenied && v && (
        <section aria-label="Record an intent" className="flex flex-col gap-3" data-control-arm>
          <GroupHeading>Record an intent</GroupHeading>
          <p className="max-w-prose text-console-meta text-muted-2">Pick the commands you intend to allow for the show that is running now, and for how long. This records an intent only. It sends nothing and cannot run a cue.</p>
          <fieldset className="flex flex-wrap gap-x-4 gap-y-2" disabled={!!d.armWorking}><legend className="text-console-sm text-muted">Commands</legend>
            {CONTROL_ACTIONS.map((a) => <Checkbox key={a} checked={d.picked.includes(a)} onChange={(on) => d.togglePick(a, on)} label={LABEL[a] ?? a} labelClassName="text-console-sm text-primary" />)}
          </fieldset>
          <FormField label={`Expires after (whole minutes, 1 to ${v.maxMinutes})`}>
            <Input type="number" inputMode="numeric" min={1} max={v.maxMinutes} step={1} value={Number.isFinite(d.minutes) ? d.minutes : ""} disabled={!!d.armWorking} onChange={(e) => d.setMinutes(e.target.value === "" ? NaN : Number(e.target.value))} className="max-w-[10rem]" />
          </FormField>
          <div className="flex flex-wrap items-center gap-2">
            <Button size="sm" variant="primary" disabled={d.whyArm !== false || !!d.armWorking || !!d.ask} aria-describedby="why-arm" onClick={d.askArm} loading={d.armWorking === "pending"}>Review and record intent</Button>
          </div>
          <WhyDisabled id="why-arm" text={d.armWorking === "unknown" ? "A recording has no confirmed answer yet. See the notice at the top of the page; nothing is sent twice by itself." : d.whyArm} />
        </section>
      )}

      <Pairing d={d} when={when} eventId={eventId} />

      <Disclosure data-control-stages title="Command evidence and what each stage means" description="From a request to an observed effect, and any command history.">
        <div className="flex flex-col gap-2">
          <p className="text-console-sm text-muted">A command would move through these in order. A request is not an acknowledgement, and an acknowledgement is not proof the effect happened. Nothing here is a connection or a success.</p>
          <ol className="flex flex-col gap-1">{STAGES.map(([k, words, why]) => <li key={k} className="text-console-sm"><span className="font-medium text-primary">{words}.</span> <span className="text-muted">{why}</span></li>)}</ol>
          {v && (v.receipts === null
            ? <p role="alert" className="text-console-sm text-status-red">The command history couldn&apos;t be read.</p>
            : v.receipts.length === 0 ? <p className="text-console-sm text-muted" data-no-receipts>No device command has been received. None can be while control is off.</p>
            : <ul className="flex flex-col gap-1" data-receipts>{v.receipts.map((r) => <li key={`${r.commandId}-${r.atMs}`} className="text-console-meta text-muted-2">{when(r.atMs)} · {r.words ?? r.stage} · command {r.commandId.slice(0, 8)}{r.detail ? ` · ${r.detail}` : ""}</li>)}</ul>)}
        </div>
      </Disclosure>

      <ConfirmDialog
        open={!!d.ask}
        title="Record this intent?"
        description={d.ask ? `For ${d.ask.commands.map((c) => LABEL[c] ?? c).join(", ")} on run ${d.ask.expected.runId.slice(0, 8)}…, issued version ${d.ask.expected.issueVersion}, for ${d.ask.minutes} minute${d.ask.minutes === 1 ? "" : "s"}.` : undefined}
        confirmLabel="Record intent"
        onConfirm={() => void d.confirmArm()}
        onCancel={d.cancelAsk}
      >
        {d.ask && (
          <ul className="list-disc pl-5 text-console-sm text-muted" data-arm-consequences>
            <li>It is recorded for the show, run and issued version you reviewed ({d.ask.expected.showId}). If the running show or its issued version is different when this is sent, nothing is recorded.</li>
            <li>It expires {d.ask.minutes} minute{d.ask.minutes === 1 ? "" : "s"} after the server records it.</li>
            {d.ask.replacing ? <li data-replacing>This replaces the intent already recorded ({d.ask.replacing.commands.map((c) => LABEL[c] ?? c).join(", ")}, expiring {when(d.ask.replacing.expiresAtMs)}). The earlier one is kept in the history as replaced.</li> : <li>No intent is recorded now, so nothing is replaced.</li>}
            <li>Device control is off, so recording this sends nothing and runs nothing.</li>
          </ul>
        )}
      </ConfirmDialog>
    </div>
  );
}

/** Emergency disarm. One press, no confirmation: it must not delay the kill. A second press while one is outstanding is held (never a parallel second request), and an unknown outcome stays visible. */
function Kill({ d }: { d: DeviceControlApi }) {
  const working = d.disarmWorking;
  return (
    <div className="flex flex-col gap-1" data-kill>
      <div className="flex flex-wrap items-center gap-2">
        <Button size="sm" variant="danger" onClick={() => void d.disarm()} loading={working === "pending"} aria-describedby="why-kill" data-kill-switch>Disarm now (emergency)</Button>
        {working === "unknown" && <span role="status" className="text-console-meta text-status-orange">No confirmed answer yet. See the notice at the top of the page.</span>}
      </div>
      <p id="why-kill" className="max-w-prose text-console-meta text-muted-2">Ends whatever intent is recorded, at once. It works even when the state above couldn&apos;t be read, and says &quot;Disarmed&quot; only after the server confirms. It cannot undo a command a device had already been authorised to send.</p>
    </div>
  );
}

function Pairing({ d, when, eventId }: { d: DeviceControlApi; when: (ms: number) => string; eventId: string }) {
  void eventId;
  const p = d.pairs; const v = d.view;
  const canManage = v ? v.capabilities.managePairing : !p.denied;
  const label = d.label;
  const labelErr = label.error;
  return (
    <Disclosure data-control-pairing title="Pairing preparation (advanced)" description="One-time codes for a future local adapter. Nothing can be paired yet.">
      <div className="flex flex-col gap-3">
        <p className="max-w-prose text-console-sm text-muted">Prepare a one-time code for a future local adapter. No adapter exists yet, so a code can&apos;t be used by anything, redeeming one issues no credential, and nothing here is paired or connected. A code is shown once, works once, expires in 10 minutes, and only its hash is kept. Making a new code does not cancel earlier ones; revoke any you don&apos;t need.</p>
        {d.lostNote && <p role="alert" className="rounded-panel border border-status-orange/30 bg-card px-fit-4 py-3 text-console-sm text-primary" data-pair-lost>{d.lostNote}</p>}
        {p.denied || !canManage ? (
          <p className="rounded-panel border border-line px-4 py-3 text-console-sm text-primary" data-pair-denied>Managing pairing preparation needs the permission to manage integrations, which this account doesn&apos;t have. Nothing about pairing is shown. <button type="button" className="cursor-pointer underline underline-offset-2" onClick={d.refreshPairs} data-pair-check-again>Check again</button></p>
        ) : p.off ? (
          <p className="text-console-sm text-muted" data-pair-off>Pairing preparation isn&apos;t installed on this database yet, so no code can be made. That is not an outage.</p>
        ) : (
          <>
            <form className="flex flex-col gap-2" onSubmit={(e) => { e.preventDefault(); void d.pair(); }} data-pair-form>
              <FormField label={`Adapter name (1 to ${v?.pairLabelMax ?? 60} characters)`} error={labelErr ?? undefined}>
                <Input value={label.text} onChange={(e) => d.setLabel(e.target.value)} autoComplete="off" />
              </FormField>
              <div><Button type="submit" size="sm" variant="secondary" loading={d.pairWorking === "pending"} disabled={d.pairWorking === "unknown"}>Make a pairing code</Button></div>
              {d.pairWorking === "unknown" && <p role="status" className="text-console-meta text-status-orange">No confirmed answer yet. See the notice at the top of the page.</p>}
            </form>
            <div className="flex flex-wrap items-center gap-2"><GroupHeading>Pairing codes</GroupHeading><Button size="sm" variant="ghost" onClick={d.refreshPairs}>Read the list again</Button></div>
            {p.stale && <p role="status" className="text-console-sm text-status-orange" data-pairs-stale>{p.stale}</p>}
            {(p.load === "loading" || p.load === "idle") && !p.list && <p role="status" className="text-console-sm text-muted">Loading the list…</p>}
            {p.load === "failed" && !p.list && <p role="alert" className="text-console-sm text-status-red" data-pairs-error>{p.failure} That is not the same as &quot;no codes&quot;.</p>}
            {p.list && p.list.length === 0 && <p className="text-console-sm text-muted" data-pairs-empty>No pairing codes have been made.</p>}
            {p.list && p.list.length > 0 && <ul className="flex flex-col" data-pairs-list>{p.list.map((x) => <PairRow key={x.id} d={d} x={x} when={when} />)}</ul>}
          </>
        )}
      </div>
      <ConfirmDialog
        open={!!d.revoke}
        title={d.revoke ? `Revoke the code for “${d.revoke.label}”?` : "Revoke"}
        description="The code can no longer be redeemed."
        confirmLabel="Revoke code"
        tone="danger"
        onConfirm={() => void d.confirmRevoke()}
        onCancel={d.cancelRevoke}
      >
        <ul className="list-disc pl-5 text-console-sm text-muted" data-revoke-consequences>
          <li>Nothing had been paired with it, and nothing is disconnected: no device was ever connected.</li>
          <li>The record stays in the list as revoked. Nothing is deleted.</li>
          <li>If it was used a moment ago, the server will say so and change nothing.</li>
        </ul>
      </ConfirmDialog>
      <CodeDialog d={d} when={when} />
    </Disclosure>
  );
}

function PairRow({ d, x, when }: { d: DeviceControlApi; x: PairingView; when: (ms: number) => string }) {
  const working = d.working(`${DEVCTL_PREFIX}-revoke:${x.id}`);
  return (
    <li className="flex flex-col gap-1 border-b border-line-soft py-3" data-pairing={x.id} data-state={x.state}>
      <div className="flex min-w-0 flex-wrap items-start justify-between gap-x-3 gap-y-1">
        <p className="min-w-0 text-console-sm font-medium text-primary [overflow-wrap:anywhere]" data-pairing-label>{x.label}</p>
        <span className={`text-console-meta font-medium ${x.state === "pending" ? "text-status-green" : "text-muted-2"}`}>{STATE_WORDS[x.state]}</span>
      </div>
      <p className="text-console-meta text-muted-2">Made {when(x.createdAtMs)} · {x.state === "used" && x.usedAtMs ? `used ${when(x.usedAtMs)} (no credential was issued)` : x.state === "revoked" && x.revokedAtMs ? `revoked ${when(x.revokedAtMs)}` : x.state === "expired" ? `expired ${when(x.expiresAtMs)}` : `expires ${when(x.expiresAtMs)}`}. Id {x.id.slice(0, 8)}…</p>
      {x.state === "pending" && <div className="flex flex-wrap gap-2"><Button size="sm" variant="ghost" disabled={!!working || !!d.revoke} onClick={() => d.askRevoke(x.id)} aria-label={`Revoke the pairing code for ${x.label}`}>Revoke code</Button>{working === "unknown" && <span role="status" className="text-console-meta text-status-orange">No confirmed answer yet.</span>}</div>}
    </li>
  );
}

function CodeDialog({ d, when }: { d: DeviceControlApi; when: (ms: number) => string }) {
  const r = d.reveal;
  if (!r) return null;
  return (
    <Modal open onClose={() => d.requestCloseReveal(r.id)} title="Your pairing code" size="md">
      <div className="flex flex-col gap-3 p-1">
        {d.pending.length > 0 && <p className="rounded-control border border-line-soft px-3 py-2 text-console-meta text-muted-2" data-code-pending>{d.pending.length} more code{d.pending.length === 1 ? " is" : "s are"} waiting: {d.pending.map((q) => `“${q.label}”`).join(", ")}. Each is shown on its own, one at a time, after you finish this one.</p>}
        <div className="flex flex-col gap-3" data-code-reveal data-code-id={r.id}>
          <p className="text-console-sm text-primary [overflow-wrap:anywhere]">Code for <strong className="font-medium">{r.label}</strong>, expires {when(r.expiresAtMs)}.</p>
          <p className="rounded-control border border-status-orange/40 px-3 py-2 text-console-sm text-primary">Copy it now. It is shown only once and cannot be retrieved later. It works once and nothing can use it yet: no adapter exists, and using it would issue no credential. Nothing is paired.</p>
          <div className="flex flex-col gap-1.5">
            <label htmlFor="pair-code" className="text-console-meta text-muted-2">Code</label>
            <input id="pair-code" readOnly value={r.masked ? "••••••" : r.code} spellCheck={false} autoComplete="off" aria-label={r.masked ? "Code (hidden)" : "Code"} data-code-token={r.masked ? "masked" : "shown"} className="w-full rounded-control border border-line-field bg-background px-3 py-2 font-mono text-console-sm tracking-widest text-primary [@media(pointer:coarse)]:min-h-11" />
          </div>
          <div className="flex flex-wrap gap-2">
            <Button size="sm" variant="secondary" onClick={() => d.toggleMask(r.id)} aria-pressed={!r.masked}>{r.masked ? "Reveal" : "Hide"}</Button>
            <Button size="sm" variant="primary" onClick={() => void d.copyCode(r.id)}>Copy</Button>
          </div>
          <p role="status" aria-live="polite" className="text-console-sm" data-code-copy>{r.copy === "copied" ? <span className="text-status-green">Copied. This does not prove you saved it.</span> : r.copy === "failed" ? <span className="text-status-red">Copying didn&rsquo;t work here. Choose Reveal and copy the code by hand before you close this.</span> : ""}</p>
          {r.closing && (
            <div role="alert" className="rounded-panel border border-status-orange/30 bg-card px-fit-4 py-3 text-console-sm" data-code-closing>
              <p className="font-medium text-primary">Close without saving the code?</p>
              <p className="mt-1 text-muted">It can&rsquo;t be shown again. You would revoke it and make a new one.</p>
              <div className="mt-2 flex flex-wrap gap-2"><Button size="sm" variant="secondary" onClick={() => d.keepReveal(r.id)}>Keep it open</Button><Button size="sm" variant="ghost" onClick={() => d.finishReveal(r.id)}>Close without saving</Button></div>
            </div>
          )}
          <div className="flex justify-end"><Button variant="primary" onClick={() => d.finishReveal(r.id)}>I&rsquo;ve saved it — {d.pending.length ? "show the next code" : "done"}</Button></div>
        </div>
      </div>
    </Modal>
  );
}
