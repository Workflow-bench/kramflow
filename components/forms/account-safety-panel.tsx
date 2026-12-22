"use client";

import { useRef, useState } from "react";
import Link from "next/link";
import { Button } from "@/components/ui/button";
import { SectionHeader, GroupHeading } from "@/components/ui/section-header";
import { Disclosure } from "@/components/ui/disclosure";
import { LoadingState } from "@/components/ui/loading-state";
import { Checkbox } from "@/components/ui/checkbox";
import { Badge } from "@/components/ui/badge";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { cn } from "@/lib/utils";
import { useAuth } from "@/components/auth/auth-context";
import { useSignOutQuestion } from "@/components/auth/sign-out-question";
import { partialNote, REVOKE_LIMIT_NOTE, SIGN_OUT_EVERYWHERE_EFFECT, SIGN_OUT_HERE_NOTE, entryLabel, type SessionEntry } from "@/lib/auth/account-sessions";
import type { AccountSessionsApi } from "./use-account-sessions";

// Signed-in devices (KF-294, Settings 10). An ACCOUNT page inside event Settings: it concerns the account signed in here, across every event, and nothing about the people in this event. It offers two real, supported actions
// (sign out this browser, sign out everywhere) and shows the account's native session list only when the sign-in service installed here can give one. Browser and system names are what each browser reported about itself.
const WRAP = "[overflow-wrap:anywhere]";
const when = (ms: number | null, none = "not recorded") => (ms === null ? none : new Date(ms).toLocaleString());

const UNSAVED_NOTE = {
  unsaved: "You have changes in Settings that aren't saved. Signing out does not save them, and they are lost when this browser signs out.",
  sending: "A change in Settings is still being saved. Signing out does not wait for it or cancel it; it may or may not complete.",
  unknown: "A change in Settings has an unconfirmed result. Signing out does not settle it; check it after you sign in again.",
} as const;

function Row({ e }: { e: SessionEntry }) {
  return (
    <li className="flex flex-col gap-0.5 border-b border-line-soft py-3 first:border-t" data-session-row={e.current ? "current" : "other"}>
      <p className={cn("text-console-sm font-medium text-primary", WRAP)}>{entryLabel(e)}{e.current ? <span className="ml-2 inline-flex align-middle"><Badge tone="accent">This browser session</Badge></span> : null}</p>
      <p className="text-console-meta text-muted-2">Started {when(e.startedAtMs)} · Last refreshed {when(e.refreshedAtMs, "not refreshed yet")} · Ends {e.expiresAtMs === null ? "when signed out" : when(e.expiresAtMs)}</p>
    </li>
  );
}

export function AccountSafetyPanel({ d, workRisk = "none" }: { d: AccountSessionsApi; workRisk?: "none" | "unsaved" | "sending" | "unknown" }) {
  const { identity, lock } = useAuth();
  const [localBusy, setLocalBusy] = useState(false);
  const [localFailed, setLocalFailed] = useState(false);
  const localGuard = useRef(false);
  // The keep-editing question is put BEFORE either request is sent (Settings 10 R1 M4); the provider is told it has been asked.
  const question = useSignOutQuestion();
  const announce = <><SectionHeader title="Signed-in devices" description="Your sign-in account, across every event: where it is signed in, and signing out here or everywhere." /><p role="status" aria-live="polite" className="sr-only" data-account-announce>{d.announce}</p></>;
  const known = identity?.name || identity?.email || null;

  async function signOutHere() {
    if (localGuard.current) return; // a second click while the first is in flight does nothing
    localGuard.current = true; setLocalBusy(true); setLocalFailed(false);
    let ok = false;
    try { const a = await question.ask(); ok = a.go ? await lock({ asked: true, discard: a.discard }) : true; } catch { ok = false; } // true when the person kept editing: nothing was sent
    localGuard.current = false; setLocalBusy(false);
    if (!ok) setLocalFailed(true);
  }

  const dialog = (
    <ConfirmDialog
      open={d.phase === "confirm" || d.phase === "sending"}
      title={d.again ? "Send a new request?" : "Sign out everywhere?"}
      description={d.again ? "A new sign out everywhere, not a repeat." : `This ends every session of ${known ?? "this account"}.`}
      confirmLabel={d.phase === "sending" ? "Signing out…" : d.again ? "Send new request" : "Sign out everywhere"}
      cancelLabel="Cancel"
      tone="danger"
      loading={d.phase === "sending"}
      confirmDisabled={d.again && !d.ack}
      onConfirm={() => void (async () => { if (d.phase !== "confirm") return; const a = await question.ask(); if (!a.go) { d.cancelEverywhere(); return; } void d.confirmEverywhere({ discard: a.discard }); })()}
      onCancel={d.cancelEverywhere}
    >
      <ul className="flex list-disc flex-col gap-1 pl-[min(1.25rem,6.25vw)] text-console-sm text-muted" data-everywhere-effects>
        <li className={WRAP}>Account: <span className="font-medium text-primary" data-everywhere-account>{identity?.email ?? known ?? "the account signed in here"}</span>. Only this account; nobody else&apos;s.</li>
        <li>{SIGN_OUT_EVERYWHERE_EFFECT}</li>
        <li>This browser is signed out as well and returns to the start page.</li>
        {workRisk !== "none" && <li data-everywhere-unsaved>{UNSAVED_NOTE[workRisk]}</li>}
        <li>Closing this box before you confirm sends nothing. Once it is sent, closing the page does not cancel it.</li>
      </ul>
      {d.again && (
        <div className="mt-3 flex flex-col gap-2 rounded-panel border border-status-orange/30 bg-card px-fit-4 py-3 text-console-sm text-primary" data-everywhere-again>
          <p>An earlier request has an unknown result. This is a <span className="font-medium">new</span> request: it doesn&apos;t repeat or settle the earlier one. It ends every session this account has when it runs, including any sign-in made since the earlier request.</p>
          <Checkbox checked={d.ack} onChange={(v) => d.setAck(v)} disabled={d.phase === "sending"} inputProps={{ "data-everywhere-ack": "" }} className="items-start" labelClassName="text-console-sm text-primary" label="I understand this is a new request that ends all sessions present when it runs." />
        </div>
      )}
    </ConfirmDialog>
  );
  const questionDialog = question.dialog;

  if (d.load === "loading") return <div className="flex flex-col gap-4" data-account data-load="loading">{announce}<div data-read-loading><LoadingState title="Loading your sessions…" className="items-start px-0 py-3 text-left" /></div></div>;
  const actions = (
    <section aria-label="Sign-out actions" className="flex flex-col gap-3" data-account-actions>
      {workRisk !== "none" && <p role="status" className="rounded-panel border border-status-orange/30 bg-card px-fit-4 py-3 text-console-sm text-status-orange" data-account-unsaved>{UNSAVED_NOTE[workRisk]}</p>}
      <div className="flex flex-col gap-1">
        <div><Button size="sm" variant="secondary" onClick={() => void signOutHere()} aria-busy={localBusy || undefined} data-signout-here>{localBusy ? "Signing out…" : "Sign out of this browser"}</Button></div>
        <p className="max-w-prose text-console-meta text-muted-2">{SIGN_OUT_HERE_NOTE}</p>
        {localFailed && <p role="alert" className="text-console-sm text-status-red" data-signout-here-failed>Couldn&apos;t confirm that this browser was signed out. It may or may not still be signed in. Try again.</p>}
      </div>
      <div className="flex flex-col gap-1">
        <div><Button size="sm" variant="danger-minor" onClick={d.askEverywhere} disabled={d.phase === "sending"} data-signout-everywhere>Sign out everywhere…</Button></div>
        <p className="max-w-prose text-console-meta text-muted-2">Ends every session of this account, in every event and on every browser and device. You will confirm first.</p>
      </div>
      {d.refusal && (
        <div role="alert" className="rounded-panel border border-status-red/30 bg-status-red/5 px-4 py-3 text-console-sm text-primary" data-everywhere-refused>
          <p className="font-semibold">The latest sign-out-everywhere request wasn&apos;t carried out.</p>
          <p className={cn("mt-1 text-muted", WRAP)}>{d.refusal.message} That says nothing about any earlier request{d.unresolved.length ? ", whose result is still unknown (below)" : ""}.</p>
          <div className="mt-2"><Button size="sm" variant="ghost" onClick={d.dismissRefusal}>Hide this message</Button></div>
        </div>
      )}
      {d.unresolved.map((u, i) => (
        <div key={u.attemptId} role="alert" className="rounded-panel border border-status-orange/30 bg-card px-fit-4 py-3 text-console-sm text-primary" data-everywhere-unknown data-attempt={u.attemptId}>
          <p className="font-semibold">The result of the sign-out-everywhere request sent at {new Date(u.startedAtMs).toLocaleTimeString()}{d.unresolved.length > 1 ? ` (request ${i + 1})` : ""} isn&apos;t known.</p>
          <p className={cn("mt-1 text-muted", WRAP)}>The answer didn&apos;t arrive or couldn&apos;t be read. It may or may not have been carried out, so don&apos;t assume your sessions are still signed in, and don&apos;t assume they ended.{u.late === "not-carried-out" ? " A late answer to this request has since said it wasn't carried out." : ""}{d.afterUnknown === "signed-out" ? " This browser is no longer signed in, which fits it having been carried out; this page can't confirm that your other sessions ended." : d.afterUnknown === "still-signed-in" ? " This browser session still works. That alone doesn't show whether your other sessions ended or stayed." : ""}</p>
          <div className="mt-2 flex flex-wrap gap-2">
            <Button size="sm" onClick={d.refresh} aria-busy={d.busy || undefined} data-everywhere-check>Check this browser</Button>
            <Button size="sm" variant="ghost" onClick={d.askEverywhere} disabled={d.phase !== "idle"}>Send a new request…</Button>
            <Button size="sm" variant="ghost" onClick={() => d.stopShowing(u.attemptId)} data-everywhere-stop>Stop showing this</Button>
          </div>
          <p className="mt-2 text-console-meta text-muted-2">&ldquo;Stop showing this&rdquo; only hides this notice. It can&apos;t settle, undo or cancel the request. To be certain which sessions remain, sign in again on another browser and look. A new request is a separate action; it is never sent automatically.</p>
        </div>
      ))}
    </section>
  );

  if (d.load === "failed" || !d.data) {
    const f = d.failure;
    return (
      <div className="flex flex-col gap-4" data-account data-load="failed">
        {announce}
        <div role="alert" className="rounded-panel border border-status-red/30 bg-status-red/5 px-4 py-3 text-console-sm text-primary" data-account-error={f?.kind ?? "unavailable"}>
          <p className="font-semibold">{f?.kind === "denied" ? "No account details. You're not signed in here." : "The account details aren't available."}</p>
          <p className={cn("mt-1 text-muted", WRAP)}>{f?.message ?? "The account details couldn't be read."}</p>
        </div>
        {f?.kind === "denied" ? (d.unresolved.length ? actions : null) : <>
          <div><Button size="sm" onClick={d.refresh} aria-busy={d.busy || undefined} data-account-try-again>Try again</Button></div>
          <p className="max-w-prose text-console-meta text-muted-2">Reading again changes nothing. You can still sign out below.</p>
          {actions}
        </>}
        {dialog}
        {questionDialog}
      </div>
    );
  }
  const dir = d.data.directory;
  return (
    <div className="flex flex-col gap-5 [&>*]:min-w-0" data-account data-load="ready" data-stale={d.stale ? "true" : "false"}>
      {announce}
      <section aria-label="Your account" className="rounded-panel border border-line-soft bg-card px-fit-4 py-3 text-console-sm" data-account-identity>
        <p className="text-console-meta text-muted-2">Signed in as</p>
        {identity ? <>
          {identity.name && <p className={cn("mt-0.5 font-medium text-primary", WRAP)} data-account-name>{identity.name}</p>}
          {identity.email && <p className={cn("text-muted", WRAP)} data-account-email>{identity.email}</p>}
        </> : <p className="mt-0.5 text-muted">Signed in</p>}
        <p className="mt-2 max-w-prose text-muted" data-account-scope>This is your sign-in account, across every event. It isn&apos;t about the people in this event: event owners can&apos;t see or end your sessions, and you can&apos;t see anyone else&apos;s here.</p>
      </section>
      {d.stale && (
        <div role="status" className="flex flex-wrap items-center gap-2 rounded-panel border border-status-orange/30 bg-card px-fit-4 py-3 text-console-sm text-status-orange" data-account-stale>
          <span className={cn("min-w-0 flex-1", WRAP)}>{d.stale}</span>
          <Button size="sm" onClick={d.refresh} aria-busy={d.busy || undefined}>Try again</Button>
        </div>
      )}
      {/* The two sign-out actions come before the session list: the list can be long (up to 50 rows shown), and the actions are the task. */}
      {actions}
      <section aria-label="Where you are signed in" className="flex flex-col gap-2" data-account-sessions>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <GroupHeading>Where you&apos;re signed in</GroupHeading>
          <Button size="sm" variant="ghost" onClick={d.refresh} aria-busy={d.busy || undefined} data-account-refresh>Refresh</Button>
        </div>
        {dir.available ? (
          <>
            <p className="max-w-prose text-console-meta text-muted-2" data-account-hint>One row per sign-in session. A session isn&apos;t a physical device: one browser can hold several. Browser and system names are what each browser reported about itself and can be wrong. Read at <span data-account-captured>{new Date(d.data.capturedAtMs).toLocaleTimeString()}</span>.</p>
            {!dir.complete && <p role="status" className="rounded-panel border border-status-orange/30 bg-card px-fit-4 py-3 text-console-sm text-status-orange" data-account-partial>{partialNote(dir.entries.length, dir.total)}</p>}
            <ul className="flex flex-col" data-sessions>{dir.entries.map((e) => <Row key={e.sessionId} e={e} />)}</ul>
            {!dir.currentVerified && <p className="text-console-meta text-muted-2">This page couldn&apos;t tell which row is this browser.</p>}
          </>
        ) : (
          <div className="flex flex-col gap-1 rounded-panel border border-line-soft px-4 py-3" data-sessions-unavailable={dir.reason}>
            <p className="text-console-sm font-semibold text-primary">A list of your sessions isn&apos;t available.</p>
            <p className={cn("text-console-sm text-muted", WRAP)}>{dir.note}</p>
          </div>
        )}
        <p className={cn("max-w-prose text-console-meta text-muted-2", WRAP)} data-revoke-one-unavailable><span className="font-medium text-muted">Ending one session isn&apos;t available.</span> {d.data.revokeOneReason}</p>
      </section>
      <section aria-label="Account safety" className="flex flex-col gap-1" data-account-guidance>
        <GroupHeading>If a device is lost or shared</GroupHeading>
        <ul className="flex list-disc flex-col gap-1 pl-[min(1.25rem,6.25vw)] text-console-sm text-muted">
          <li>Sign out everywhere, then sign in again only on devices you trust.</li>
          <li>Change your password with the <Link href="/reset" className="inline-flex min-h-8 items-center text-primary underline [@media(pointer:coarse)]:min-h-11">password reset page</Link>. Opening it sends nothing.</li>
          <li>Removing someone from an event is a different matter. It is done under Collaborators and affects that person&apos;s access to that event only.</li>
        </ul>
        <Disclosure className="mt-2" data-account-limits title="What signing out does and doesn&apos;t do" description="What ends, what stays, and why one session can't be ended on its own." bodyClassName="text-console-meta text-muted-2">
          <p className="max-w-prose">{REVOKE_LIMIT_NOTE}</p>
          <p className="mt-2 max-w-prose">Signing out doesn&apos;t save, recover or cancel anything. Changes you hadn&apos;t saved are not kept, and a change already sent may still complete.</p>
        </Disclosure>
      </section>
      {dialog}
      {questionDialog}
    </div>
  );
}
