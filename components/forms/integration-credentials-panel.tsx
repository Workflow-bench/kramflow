"use client";

import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { FormField } from "@/components/ui/form-field";
import { Modal } from "@/components/ui/modal";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { GroupHeading, SectionHeader } from "@/components/ui/section-header";
import { Disclosure } from "@/components/ui/disclosure";
import { LoadingState } from "@/components/ui/loading-state";
import { ErrorState } from "@/components/ui/error-state";
import { EmptyState } from "@/components/ui/empty-state";
import { Badge } from "@/components/ui/badge";
import { AttemptsFor, MutationScope } from "@/components/cue-sheet/mutation-context";
import { useEventClock } from "@/lib/event-context";
import { EXPIRY_OPTIONS, LABEL_MAX, STATUS_WORD, abilityText, formatWhen, shortId, statusOf, type CredStatus, type CredView } from "@/lib/external-api/contract";
import { EXT_PREFIX, type ExternalApi } from "@/components/forms/use-external-api";

// External API, Settings 07. WHAT WORKS: an approved external tool can READ this event's stored show state with a revocable, event-scoped key. WHAT DOES NOT: the key cannot control the show. Live control stays unavailable
// (the control actions are refused for every key), so this is not a Companion or Stream Deck control integration. An active key is not a connected device and the state is not a promise that anything is in step.
// The one-time secret lives only in the page's memory (see use-external-api.ts) and is drawn only inside the reveal dialog.

/** Notices that must stay on the page whichever Settings section is open: an External API request with no confirmed answer, and the access-withdrawn warning. */
export function ExternalApiNotices({ x }: { x: ExternalApi }) {
  return (
    <div data-extapi-notices className="mb-4 flex flex-col gap-2 empty:hidden">
      <MutationScope value={x.mutations}><AttemptsFor prefix={EXT_PREFIX} /></MutationScope>
      {x.denial && <p role="status" className="rounded-panel border border-status-orange/30 px-4 py-3 text-console-sm text-status-orange" data-extapi-denial>{x.denial}</p>}
    </div>
  );
}

const STATUS_TONE: Record<CredStatus, string> = { active: "text-status-green", expired: "text-status-orange", revoked: "text-muted-2", legacy_control: "text-status-orange" };
const radioCls = "h-4 w-4 accent-[var(--color-accent)] [@media(pointer:coarse)]:h-5 [@media(pointer:coarse)]:w-5";

export function IntegrationCredentialsPanel({ x, eventId }: { x: ExternalApi; eventId: string }) {
  const tz = useEventClock().timezone;
  const origin = useSyncExternalStore(() => () => {}, () => window.location.origin, () => "");
  // Closing the create dialog returns keyboard focus to where it came from.
  const wasOpen = useRef(false);
  const open = !!x.create || !!x.reveal;
  useEffect(() => {
    if (wasOpen.current && !open && (!document.activeElement || document.activeElement === document.body)) document.getElementById("create-credential-btn")?.focus();
    wasOpen.current = open;
  }, [open]);

  const intro = (
    <div className="flex flex-col gap-3">
      <SectionHeader title="External API" description="Let an approved external tool read this event's show state, using a key that you can name, rotate and revoke." />
      <div className="rounded-panel border border-line-soft bg-card px-fit-4 py-3" data-extapi-capability>
        <p className="text-console-sm font-medium text-primary">What works now: read-only show state</p>
        <p className="mt-1 text-console-meta text-muted-2">A tool holding a key can read whether the show is idle, running or on hold, the active session, and the current and next cue with their lengths. It cannot change anything.</p>
        <p className="mt-2 text-console-sm font-medium text-primary">Control actions are unavailable</p>
        <p className="mt-1 text-console-meta text-muted-2" data-extapi-control-unavailable>No key can start, hold, resume or advance the show, and this is not a Companion or Stream Deck control integration. A key being active does not mean a device is connected or that the show is in step with it.</p>
      </div>
      <p className="max-w-prose text-console-meta text-muted-2" data-extapi-compare><strong className="font-medium text-muted">Connections</strong> bring records in from another system. <strong className="font-medium text-muted">External API</strong> lets a tool read this event&rsquo;s state out. <strong className="font-medium text-muted">Device control</strong> is a separate, unfinished section for commands to devices.</p>
    </div>
  );

  if (x.ownerOnly) {
    return <div className="flex flex-col gap-4" data-extapi data-load="owner-only">{intro}<div className="flex flex-wrap items-start gap-x-3 gap-y-1" data-extapi-owner-only><Badge>Read only</Badge><p className="min-w-0 flex-1 basis-64 text-console-sm text-muted">Only the event owner can create, rename, replace or revoke External API keys. You can ask the owner, or leave this to them. Nothing about the keys is shown to other roles.</p></div><Guidance x={x} origin={origin} eventId={eventId} /></div>;
  }
  if (x.load === "loading") return <div className="flex flex-col gap-4" data-extapi data-load="loading">{intro}<div data-read-loading><LoadingState title="Loading the keys…" className="items-start px-0 py-3 text-left" /></div></div>;
  if (x.load === "failed") {
    const denied = x.failure?.kind === "denied" || x.failure?.kind === "missing";
    return (
      <div className="flex flex-col gap-4" data-extapi data-load="failed">
        {intro}
        <div data-extapi-read-note>
          <ErrorState
            title={denied ? "The keys can't be shown." : "Couldn't read the keys."}
            body={`${x.failure?.message ?? ""} ${denied ? "" : "That is not the same as \"no keys\", and it says nothing about whether any tool is connected, so nothing is shown."}`.trim()}
            onRetry={x.busy ? undefined : x.refresh}
            retryLabel="Try again"
            className="py-6"
          />
        </div>
      </div>
    );
  }
  if (x.storageMissing) return <div className="flex flex-col gap-4" data-extapi data-load="storage-missing">{intro}<p className="rounded-panel border border-dashed border-line px-4 py-3 text-console-sm text-muted" data-storage-missing>External API keys aren&rsquo;t enabled on this database yet, so none can be created or listed. Nothing is wrong with your event; an administrator needs to apply the prepared update first.</p></div>;

  const list = x.list ?? [];
  const now = x.serverNowMs ?? 0;
  const active = list.filter((c) => !c.revokedAt);
  const revoked = list.filter((c) => c.revokedAt);
  const busyCreate = !!x.createWorking;
  // A create with no confirmed answer hides its dialog so the notice (Check / send again / stop tracking) is reachable; the draft and the attempt are kept.
  const createHidden = !!x.create && (x.create.hidden || x.createWorking === "unknown");
  const canCreate = !x.reveal && (!x.create || createHidden);
  const conf = x.confirm;

  return (
    <div className="flex min-w-0 flex-col gap-5 [&_p]:[overflow-wrap:anywhere]" data-extapi data-load="ready">
      {intro}
      <section className="flex flex-col gap-3" aria-labelledby="extapi-keys" data-extapi-keys>
        <GroupHeading id="extapi-keys">Keys</GroupHeading>
        {x.stale && <p role="status" className="rounded-panel border border-status-orange/30 bg-card px-fit-4 py-3 text-console-sm text-status-orange" data-extapi-stale>{x.stale} <button type="button" className="cursor-pointer underline underline-offset-2" onClick={x.refresh}>Refresh</button></p>}
        <div className="flex flex-wrap items-center gap-2">
          <Button id="create-credential-btn" size="sm" variant="primary" disabled={!canCreate} onClick={x.openCreate}>{createHidden ? "Continue creating key" : "Create read-only key"}</Button>
          <Button size="sm" variant="ghost" onClick={x.refresh} loading={x.busy}>Refresh</Button>
          <span className="text-console-meta text-muted-2" data-read-time>List read {x.capturedAt ? new Date(x.capturedAt).toLocaleTimeString() : "just now"}. Expiry is judged on the server&rsquo;s clock. Refresh only re-reads this list.</span>
        </div>
        <p role="status" aria-live="polite" className={`text-console-sm ${x.note ? (x.note.ok ? "text-status-green" : "text-status-red") : "sr-only"}`} data-extapi-note>{x.note?.text ?? ""}</p>

        {x.lost && (
          <div role="alert" className="rounded-panel border border-status-orange/30 bg-card px-fit-4 py-3 text-console-sm" data-extapi-lost>
            <p className="font-medium text-primary">The key can&rsquo;t be shown again</p>
            <p className="mt-1 text-muted">{x.lost.message}</p>
            <div className="mt-2 flex flex-wrap gap-2">
              <Button size="sm" variant="secondary" onClick={() => x.askRotate(x.lost!.credential.id)}>Replace it with a new key</Button>
              <Button size="sm" variant="ghost" onClick={() => x.askRevoke(x.lost!.credential.id)}>Revoke access</Button>
            </div>
          </div>
        )}

        {active.length === 0 && <div data-empty><EmptyState title={`No active keys${revoked.length ? ` (${revoked.length} revoked, listed below)` : ""}.`} body="Choose Create read-only key to let a tool read this event’s state." className="py-8" /></div>}
        <ul className="flex flex-col" data-extapi-list>
          {active.map((c) => <Card key={c.id} x={x} c={c} tz={tz} now={now} />)}
        </ul>
        {revoked.length > 0 && (
          <Disclosure data-extapi-revoked title={`Revoked keys (${revoked.length})`} description="Revoked keys stay listed for history. They no longer work and cannot be restored.">
            <ul className="flex flex-col">{revoked.map((c) => <Card key={c.id} x={x} c={c} tz={tz} now={now} />)}</ul>
          </Disclosure>
        )}
        <p className="max-w-prose text-console-meta text-muted-2" data-extapi-use-note>&ldquo;Last authorized request&rdquo; is the last time the server accepted this key. It is recorded at most once a minute and best effort, so a blank can also mean the use could not be recorded. A recent time is not proof that a device is connected, and an old one is not proof it is not.</p>
      </section>

      <Guidance x={x} origin={origin} eventId={eventId} />

      <Modal open={!!x.create && !createHidden && !x.reveal} onClose={x.hideCreate} title="Create a read-only key" size="md">
        {x.create && (
          <form className="flex flex-col gap-4 p-1" onSubmit={(e) => { e.preventDefault(); void x.saveCreate(); }} data-extapi-create>
            <FormField label={`Name (what will use it, up to ${LABEL_MAX} characters)`} error={x.create.errors.label}>
              <Input autoFocus value={x.create.label} maxLength={200} disabled={busyCreate} onChange={(e) => x.setCreate("label", e.target.value)} placeholder="For example: FOH Stream Deck" autoComplete="off" />
            </FormField>
            <fieldset className="flex flex-col gap-2" disabled={busyCreate}>
              <legend className="text-console-meta text-muted-2">Expires</legend>
              {EXPIRY_OPTIONS.map((o) => (
                <label key={String(o.days)} className="flex min-h-8 items-center gap-2 text-console-sm text-primary [@media(pointer:coarse)]:min-h-11">
                  <input type="radio" name="expiry" className={radioCls} checked={x.create!.days === o.days} onChange={() => x.setCreate("days", o.days)} /> {o.label}
                </label>
              ))}
              <p className="text-console-meta text-muted-2" data-expiry-policy>The suggested 90 days is a proposed default, not an agreed policy. Expiry is counted by the server and refused by the server after it passes. Keys made before this option existed do not expire; revoke them yourself.</p>
            </fieldset>
            <div className="rounded-control border border-line-soft p-3 text-console-meta text-muted-2" data-permissions>
              <p className="font-medium text-muted">What this key can do</p>
              <ul className="mt-1 list-disc pl-5"><li>Read this event&rsquo;s show state, and only this event&rsquo;s.</li><li>It cannot control the show or see notes, contacts or people.</li><li>You will see the key once. It cannot be shown again.</li></ul>
            </div>
            {x.create.errors._ && <p role="alert" className="text-console-sm text-status-red" data-extapi-error>{x.create.errors._}</p>}
            {x.create.note && <p role="status" className="text-console-sm text-status-orange">{x.create.note}</p>}
            {busyCreate && <p role="status" className="text-console-sm text-muted">{x.createWorking === "unknown" ? "No confirmed answer yet. See the notice at the top of the page; nothing is sent twice by itself." : "Creating…"}</p>}
            <div className="flex flex-wrap justify-end gap-2">
              <Button type="button" variant="ghost" onClick={busyCreate ? x.hideCreate : x.closeCreate}>{busyCreate ? "Hide" : "Cancel"}</Button>
              <Button type="submit" variant="primary" disabled={busyCreate} loading={x.createWorking === "pending"}>Create read-only key</Button>
            </div>
          </form>
        )}
      </Modal>

      <ConfirmDialog
        open={!!conf}
        title={conf?.kind === "revoke" ? `Revoke access for “${conf.label}”?` : conf ? `Replace the key for “${conf.label}”?` : ""}
        description={conf ? (conf.kind === "revoke" ? `Key ${conf.shortId}… will stop working for the tool that uses it.` : `A new key is made for “${conf.label}” and the current one (${conf.shortId}…) is revoked, in one step.`) : undefined}
        confirmLabel={conf?.kind === "revoke" ? "Revoke access" : "Replace key"}
        tone={conf?.kind === "revoke" ? "danger" : "default"}
        onConfirm={() => void x.confirmNow()}
        onCancel={x.cancelConfirm}
      >
        {conf && (
          <ul className="list-disc pl-5 text-console-sm text-muted" data-confirm-consequences>
            {conf.kind === "revoke" ? <>
              <li>Future requests with this key stop working. This cannot be undone.</li>
              <li>The key stays in the history list. Nothing else is deleted.</li>
              <li>A request that was already authorized is not cancelled or undone.</li>
              <li>Tools using it affect only that tool; other keys keep working.</li>
            </> : <>
              <li>The new key has the same name and the same read-only access. You will see it once.</li>
              <li>The old key stops working at once, so update the tool before you close the key. A tool with the old key will be refused.</li>
              <li>If the answer is lost, the new key cannot be shown again; you would replace it again.</li>
              <li>A request already authorized is not undone.</li>
            </>}
            {list.find((c) => c.id === conf.id) && list.find((c) => c.id === conf.id)!.version !== conf.version && <li data-confirm-changed className="text-status-orange">This key changed since you opened this. Confirming applies to the version you saw and will be refused if it moved; cancel and look again.</li>}
          </ul>
        )}
      </ConfirmDialog>

      <RevealDialog x={x} tz={tz} />
    </div>
  );
}

function Card({ x, c, tz, now }: { x: ExternalApi; c: CredView; tz: string | undefined; now: number }) {
  const status = statusOf(c, now);
  const working = x.working(c.id);
  const renaming = x.rename?.id === c.id ? x.rename : null;
  const gone = status === "revoked";
  const canRotate = status === "active" && !working;
  return (
    <li className="flex flex-col gap-2 border-b border-line-soft py-3" data-credential={c.id} data-status={status}>
      <div className="flex min-w-0 flex-wrap items-start justify-between gap-x-3 gap-y-1">
        <p className="min-w-0 text-console-sm font-medium text-primary [overflow-wrap:anywhere]" data-credential-label>{c.label}</p>
        <span className={`text-console-meta font-medium ${STATUS_TONE[status]}`} data-credential-status>{STATUS_WORD[status]}</span>
      </div>
      <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5 text-console-meta text-muted-2">
        <dt>Can do</dt><dd className="min-w-0 [overflow-wrap:anywhere]" data-credential-abilities>{abilityText(c.scopes).join("; ")}</dd>
        <dt>Created</dt><dd>{formatWhen(c.createdAt, tz)}</dd>
        <dt>Last authorized request</dt><dd data-credential-lastused>{c.lastUsedAt ? formatWhen(c.lastUsedAt, tz) : "None observed"}</dd>
        <dt>Expires</dt><dd data-credential-expiry>{c.expiresAt ? `${formatWhen(c.expiresAt, tz)}${status === "expired" ? " (expired)" : ""}` : "Does not expire"}</dd>
        {c.revokedAt && <><dt>Revoked</dt><dd>{formatWhen(c.revokedAt, tz)}</dd></>}
        <dt>Identifier</dt><dd className="font-mono" data-credential-id>{shortId(c.id)}…</dd>
      </dl>
      {status === "legacy_control" && <p className="text-console-meta text-status-orange" data-legacy-control>This older key was made before control was paused. It cannot control the show now and cannot be replaced. Revoke it; a read-only key can be created instead.</p>}
      {working && <p role="status" className="text-console-meta text-muted">{working === "unknown" ? "A change to this key has no confirmed answer yet. See the notice at the top of the page." : "Changing…"}</p>}
      {renaming ? <RenameForm x={x} r={renaming} /> : !gone && (
        <div className="flex flex-wrap gap-2">
          <Button size="sm" variant="ghost" disabled={!!working || !!x.rename} onClick={() => x.openRename(c.id)} aria-label={`Rename ${c.label}`}>Rename label</Button>
          {status === "active" && <Button size="sm" variant="secondary" disabled={!canRotate || !!x.confirm} onClick={() => x.askRotate(c.id)} aria-label={`Replace the key for ${c.label}`}>Replace key</Button>}
          <Button size="sm" variant="ghost" disabled={!!working || !!x.confirm} onClick={() => x.askRevoke(c.id)} aria-label={`Revoke access for ${c.label}`}>Revoke access</Button>
        </div>
      )}
    </li>
  );
}

function RenameForm({ x, r }: { x: ExternalApi; r: NonNullable<ExternalApi["rename"]> }) {
  const stale = r.stale;
  return (
    <form className="flex flex-col gap-2 rounded-control border border-line-soft p-3" onSubmit={(e) => { e.preventDefault(); void x.saveRename(); }} data-rename>
      <FormField label="Label" error={r.errors.label}>
        <Input autoFocus value={r.label} maxLength={200} disabled={!!stale} onChange={(e) => x.setRenameLabel(e.target.value)} autoComplete="off" />
      </FormField>
      {r.errors._ && <p role="alert" className="text-console-sm text-status-red">{r.errors._}</p>}
      {r.note && <p role="status" className="text-console-sm text-status-orange">{r.note}</p>}
      {stale && (
        <div role="alert" className="rounded-panel border border-status-orange/30 bg-card px-fit-4 py-3 text-console-sm" data-rename-stale>
          <p className="font-medium text-primary">This key changed since you opened it</p>
          {stale.phase === "reading" && <p className="mt-1 text-muted">Reading what is stored now…</p>}
          {stale.phase === "failed" && <><p className="mt-1 text-muted">What is stored now couldn&rsquo;t be read. Neither choice is available until it is.</p><Button size="sm" variant="secondary" className="mt-2" onClick={x.renameReread}>Try again</Button></>}
          {stale.phase === "gone" && <p className="mt-1 text-muted">It was revoked or removed elsewhere, so it can&rsquo;t be renamed.</p>}
          {stale.phase === "ready" && stale.row && (
            <>
              <p className="mt-1 text-muted">Stored name: <span className="text-primary [overflow-wrap:anywhere]">{stale.row.label}</span></p>
              <div className="mt-2 flex flex-wrap gap-2">
                <Button size="sm" variant="secondary" onClick={x.renameUseStored}>Use stored name</Button>
                <Button size="sm" variant="ghost" onClick={x.renameKeepMine}>Keep my edit and review</Button>
              </div>
            </>
          )}
        </div>
      )}
      <div className="flex flex-wrap gap-2">
        <Button type="submit" size="sm" variant="primary" disabled={!!stale}>Save name</Button>
        <Button type="button" size="sm" variant="ghost" onClick={x.closeRename}>Cancel</Button>
      </div>
      <p className="text-console-meta text-muted-2">Renaming changes only the label. The key and what it may do stay the same.</p>
    </form>
  );
}

function RevealDialog({ x, tz }: { x: ExternalApi; tz: string | undefined }) {
  const r = x.reveal;
  if (!r) return null;
  return (
    <Modal open onClose={() => x.requestCloseReveal(r.id)} title={r.kind === "create" ? "Your new key" : "Your replacement key"} size="md">
      <div className="flex flex-col gap-3 p-1">
        {x.pending.length > 0 && <p className="rounded-control border border-line-soft px-3 py-2 text-console-meta text-muted-2" data-reveal-pending>{x.pending.length} more new {x.pending.length === 1 ? "key is" : "keys are"} waiting: {x.pending.map((q) => `“${q.label}”`).join(", ")}. Each is shown on its own, one at a time, after you finish this one. None is lost until you close it.</p>}
        <div className="flex flex-col gap-3" data-reveal data-reveal-id={r.id}>
        <p className="text-console-sm text-primary [overflow-wrap:anywhere]">Key for <strong className="font-medium">{r.label}</strong>{r.expiresAt ? ` — expires ${formatWhen(r.expiresAt, tz)}` : " — does not expire"}.</p>
        <p className="rounded-control border border-status-orange/40 px-3 py-2 text-console-sm text-primary" data-reveal-warning>Copy it now and keep it in the external tool&rsquo;s protected settings. It is shown only once and cannot be retrieved later{r.kind === "rotate" ? ". The previous key no longer works" : ""}. It is not a share link; do not put it in a URL.</p>
        <div className="flex flex-col gap-1.5">
          <label htmlFor="reveal-token" className="text-console-meta text-muted-2">Key</label>
          <input id="reveal-token" readOnly value={r.masked ? "•".repeat(32) : r.token} spellCheck={false} autoComplete="off" aria-label={r.masked ? "Key (hidden)" : "Key"} data-reveal-token={r.masked ? "masked" : "shown"} className="w-full rounded-control border border-line-field bg-background px-3 py-2 font-mono text-console-sm text-primary [overflow-wrap:anywhere] [@media(pointer:coarse)]:min-h-11" />
        </div>
        <div className="flex flex-wrap gap-2">
          <Button size="sm" variant="secondary" onClick={() => x.toggleMask(r.id)} aria-pressed={!r.masked}>{r.masked ? "Reveal" : "Hide"}</Button>
          <Button size="sm" variant="primary" onClick={() => void x.copySecret(r.id)}>Copy</Button>
        </div>
        <p role="status" aria-live="polite" className="text-console-sm" data-copy-status>
          {r.copy === "copied" ? <span className="text-status-green">Copied. Paste it into the tool now; this does not prove you saved it.</span> : r.copy === "failed" ? <span className="text-status-red">Copying didn&rsquo;t work here. Choose Reveal and copy the key by hand before you close this.</span> : ""}
        </p>
        <TestBox x={x} token={r.token} label="Test this key" scope={r.id} />
        {r.closing && (
          <div role="alert" className="rounded-panel border border-status-orange/30 bg-card px-fit-4 py-3 text-console-sm" data-reveal-closing>
            <p className="font-medium text-primary">Close without saving the key?</p>
            <p className="mt-1 text-muted">It can&rsquo;t be shown again. If you lose it you will have to {r.kind === "rotate" ? "replace" : "revoke and recreate"} it.</p>
            <div className="mt-2 flex flex-wrap gap-2"><Button size="sm" variant="secondary" onClick={() => x.keepReveal(r.id)}>Keep it open</Button><Button size="sm" variant="ghost" onClick={() => x.finishReveal(r.id)}>Close without saving</Button></div>
          </div>
        )}
        <div className="flex justify-end"><Button variant="primary" onClick={() => x.finishReveal(r.id)}>I&rsquo;ve saved it — {x.pending.length ? "show the next key" : "done"}</Button></div>
        </div>
      </div>
    </Modal>
  );
}

/** A deliberate read-only request to THIS event's own state endpoint, with a key held only in memory. It contacts nothing else and says only what it observed. */
function TestBox({ x, token, label, scope }: { x: ExternalApi; token: string; label: string; scope: string | null }) {
  const t = x.testFor === scope ? x.test : null;
  return (
    <div className="rounded-control border border-line-soft p-3" data-test-box>
      <div className="flex flex-wrap items-center gap-2">
        <Button size="sm" variant="ghost" onClick={() => void x.runTest(token, scope)} loading={x.testRunning} disabled={!token}>{label}</Button>
        <span className="text-console-meta text-muted-2">Makes one read-only request to this app&rsquo;s own state endpoint. It sends nothing to any device or other service.</span>
      </div>
      <p role="status" aria-live="polite" className="mt-2 text-console-sm" data-test-result>
        {t ? <>
          <span className={t.phase === "ok" ? "text-status-green" : "text-status-orange"}>{t.message}</span>
          {t.phase === "ok" && <span className="block text-console-meta text-muted-2">Observed {t.observedAt ? new Date(t.observedAt).toLocaleTimeString() : ""}: state version {t.stateVersion}, {t.liveStatus}. This shows the stored show state at that moment; it does not show a connected device or readiness.</span>}
          <span className="block text-console-meta text-muted-2">Checked {new Date(t.checkedAtMs).toLocaleTimeString()}{t.status ? ` · HTTP ${t.status}` : ""}.</span>
        </> : ""}
      </p>
    </div>
  );
}

function Guidance({ x, origin, eventId }: { x: ExternalApi; origin: string; eventId: string }) {
  const endpoint = `${origin || "https://YOUR-KRAMFLOW-HOST"}/api/v1/events/${eventId}/state`;
  const curl = `curl -sS -H "Authorization: Bearer $KRAMFLOW_API_KEY" "${endpoint}"`;
  const [copied, setCopied] = useState<"none" | "ok" | "failed">("none");
  const [entered, setEntered] = useState("");
  const [shown, setShown] = useState(false);
  return (
    <Disclosure data-extapi-guidance title="How to connect a tool, and troubleshooting" description="The endpoint, an example request, limits, error codes, and a test for a key you already have.">
      <div className="flex flex-col gap-3 text-console-meta text-muted-2">
        <p>Put the key in the external tool&rsquo;s protected settings (an environment variable or secret field). It is not a share link, and it must never be put in a URL, a bookmark or a screenshot. Only the Authorization header is read.</p>
        <div>
          <p className="font-medium text-muted">This event&rsquo;s endpoint</p>
          <p className="font-mono text-console-sm text-primary [overflow-wrap:anywhere]" data-endpoint>GET {endpoint}</p>
          <p className="mt-1">Header: <span className="font-mono">Authorization: Bearer &lt;your key&gt;</span></p>
        </div>
        <div>
          <p className="font-medium text-muted">Example request (the key stays in an environment variable)</p>
          <p className="font-mono text-console-sm text-primary [overflow-wrap:anywhere]" data-curl>{curl}</p>
          <Button size="sm" variant="ghost" className="mt-1" onClick={async () => { try { await navigator.clipboard.writeText(curl); setCopied("ok"); } catch { setCopied("failed"); } }}>Copy example</Button>
          <span role="status" aria-live="polite" className="ml-2 text-console-sm">{copied === "ok" ? "Copied (it contains no key)." : copied === "failed" ? "Copying didn’t work here. Select the text above." : ""}</span>
        </div>
        <p data-scope-meaning><strong className="font-medium text-muted">Access:</strong> a read-only key can only read this event&rsquo;s state. It cannot control the show, and a key from another event is refused.</p>
        <p data-polling><strong className="font-medium text-muted">Polling and limits:</strong> poll no faster than you need, such as every few seconds. Each key is limited per minute (default 120, set by the server&rsquo;s configuration) and a limited request gets 429 with a Retry-After header. The limit is counted per server instance, so it is backpressure, not a capacity promise.</p>
        <p data-troubleshoot><strong className="font-medium text-muted">If it doesn&rsquo;t work:</strong> 401 means the key is wrong, revoked, expired or for another event. 429 means slow down. 503 means the state could not be read right now. A 200 shows the stored show state at that moment, not that a device is connected.</p>
        <div className="flex flex-col gap-2" data-test-entered>
          <label htmlFor="extapi-test-key" className="font-medium text-muted">Test a key you already have (held in memory only)</label>
          <div className="flex flex-wrap gap-2">
            <input id="extapi-test-key" type={shown ? "text" : "password"} value={entered} onChange={(e) => setEntered(e.target.value)} autoComplete="off" spellCheck={false} maxLength={300} className="min-h-9 min-w-0 flex-1 rounded-control border border-line-field bg-background px-3 font-mono text-base text-primary sm:text-console-sm [@media(pointer:coarse)]:min-h-11" />
            <Button size="sm" variant="ghost" onClick={() => setShown((v) => !v)} aria-pressed={shown}>{shown ? "Hide" : "Reveal"}</Button>
          </div>
          <TestBox x={x} token={entered.trim()} label="Test read access" scope={null} />
          <p>The key is not stored or sent anywhere except in this one request, and it is cleared when you leave this page.</p>
        </div>
      </div>
    </Disclosure>
  );
}
