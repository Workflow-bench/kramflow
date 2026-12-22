"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { MyInsight } from "@/components/readiness/my-insight";
import { MutationNotices, MutationScope, useCreateMutations } from "@/components/cue-sheet/mutation-context";
import { intentKey } from "@/lib/use-readiness";
import { boundedRead } from "@/lib/bounded-read";
import { clearOffline, identityEpoch, isRefusal, readOffline, useSessionIdentity, writeOffline } from "@/lib/readiness-cache";
import { useNowMs } from "@/lib/use-now";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { ErrorState } from "@/components/ui/error-state";
import { LoadingState } from "@/components/ui/loading-state";
import { useToast } from "@/components/ui/toast";
import { EventShellHeader } from "@/components/operator/event-shell-header";
import { useEventClock, useEventId } from "@/lib/event-context";
import { useConnectionStatus } from "@/lib/store";
import { CALL_LABEL, ageLabel, responseNeeded, type Assignment, type NextCall } from "@/lib/domain/requirements";
import { EssentialsList } from "@/components/readiness/essentials-panel";
import { whenLabel } from "@/components/readiness/parts";
import { parseMe, type MeData } from "@/components/readiness/my-call-parse";

// The personal next-call page (KF-193): the person's own next call first, with the response still owed and what changed; then their other calls, each answerable on its own; then their
// appearances; then the essentials. Phone first. Nothing about anyone else is in the data it receives.
// Everything loaded, cached, answered or pending belongs to ONE signed-in account on ONE event: the inner view is keyed by both, so a different account or event starts from nothing,
// an answer still on its way is ignored, and no old call is ever drawn under another event.
const WRAP = "min-w-0 max-w-full [overflow-wrap:anywhere]";
// break-word (not anywhere): a button stays as wide as its longest word, so a pair stacks instead of splitting the words.
const WRAP_BTN = "h-auto min-h-11 max-w-full grow whitespace-normal py-2 [overflow-wrap:break-word] sm:grow-0";
type St =
  | { phase: "loading" }
  | { phase: "disabled" }
  | { phase: "refused" }
  | { phase: "error"; why: string; cached: { at: number; data: MeData } | null }
  | { phase: "ready"; data: MeData; at: number; stale: string | null };
type Result = { ok: boolean; text: string; changed?: boolean };
/** A call whose answer was refused because it changed: no further answer against that known-rejected version until a validated fresh read has supplied the current details. */
type Awaiting = Record<string, { baseVersion: number; failed: string | null }>;

export function MyCall() {
  const eventId = useEventId();
  const identity = useSessionIdentity();
  const connection = useConnectionStatus();
  const shell = <EventShellHeader title="My call" connectionStatus={connection} />;
  if (identity === undefined) return <main className="min-h-screen bg-background flex flex-col">{shell}<div className="mx-auto w-full max-w-xl px-[min(1rem,5vw)] py-5"><LoadingState title="Checking who is signed in…" /></div></main>;
  if (identity === null) return <main className="min-h-screen bg-background flex flex-col">{shell}<div className="mx-auto w-full max-w-xl px-[min(1rem,5vw)] py-5"><ErrorState title="Sign in to see your call" body="Nothing is shown or kept on this device while nobody is signed in." /></div></main>;
  return <MyCallInner key={`${identity}|${eventId}`} identity={identity} eventId={eventId} shell={shell} />;
}

function MyCallInner({ identity, eventId, shell }: { identity: string; eventId: string; shell: React.ReactNode }) {
  const clock = useEventClock();
  const [st, setSt] = useState<St>({ phase: "loading" });
  const alive = useRef(false);
  const seq = useRef(0);
  const inflight = useRef(false);
  const [awaiting, setAwaiting] = useState<Awaiting>({});
  const loadRef = useRef<() => Promise<void>>(async () => {});

  const load = useCallback((): Promise<void> => {
    const mine = ++seq.current;
    const epoch = identityEpoch();
    inflight.current = true;
    queueMicrotask(() => { if (mine === seq.current) setAwaiting((a) => (Object.values(a).some((v) => v.failed) ? Object.fromEntries(Object.entries(a).map(([k, v]) => [k, { ...v, failed: null }])) : a)); }); // a new read is under way: say "fetching", not the last failure
    const current = () => alive.current && mine === seq.current && epoch === identityEpoch();
    const fail = (why: string) => {
      const c = readOffline<unknown>("my-call", eventId); // this account's own copy for this event, only because the server could not be used; validated again before use
      const p = c ? parseMe(c.data, identity) : null;
      const cached = c && p && "data" in p ? { at: c.savedAt, data: p.data } : null;
      setSt((prev) => (prev.phase === "ready" ? { ...prev, stale: why } : { phase: "error", why, cached }));
      setAwaiting((a) => (Object.keys(a).length ? Object.fromEntries(Object.entries(a).map(([k, v]) => [k, { ...v, failed: why }])) : a)); // the current details have NOT arrived
    };
    return boundedRead(`/api/events/${encodeURIComponent(eventId)}/me`)
      .then(({ status, ok, json }) => {
        if (!current()) return;
        if (isRefusal(status)) {
          clearOffline(); // refused: nothing is offered and nothing is kept
          setSt({ phase: "refused" });
          return;
        }
        if (!ok) return fail(`The server answered ${status}.`);
        const p = parseMe(json, identity);
        if ("error" in p) return fail(p.error);
        if (p.off) return setSt({ phase: "disabled" });
        writeOffline("my-call", eventId, p.data.userId, p.data); // only an answer that passed the checks above is kept
        setSt({ phase: "ready", data: p.data, at: Date.now(), stale: null });
        setAwaiting((a) => (Object.keys(a).length ? {} : a)); // a validated current read has supplied the details: the person may decide again, against exactly that version
      })
      .catch((e) => {
        if (current()) fail(e instanceof DOMException && e.name === "AbortError" ? "The server took too long to answer." : "The server couldn't be reached.");
      })
      .finally(() => { if (mine === seq.current) inflight.current = false; });
  }, [eventId, identity]);
  useEffect(() => { loadRef.current = load; }, [load]);
  const mutations = useCreateMutations(() => void loadRef.current());
  useEffect(() => {
    alive.current = true;
    void load();
    const t = setInterval(() => { if (document.visibilityState === "visible" && !inflight.current) void load(); }, 30_000);
    const counter = seq;
    return () => { alive.current = false; counter.current++; clearInterval(t); };
  }, [load]);

  const [pending, setPending] = useState<Set<string>>(new Set());
  const [results, setResults] = useState<Record<string, Result>>({});
  const guard = useRef(new Set<string>()); // same-turn duplicate protection per call
  const toast = useToast();
  /**
   * Answer or acknowledge ONE call through the shared lifecycle: bounded, an unknown outcome is said as unknown and never resent by itself. The command carries the version of the call
   * that was on screen; if the call changed, the server refuses, the fresh details are shown, and the person decides again. Nothing is ever resubmitted automatically.
   */
  async function respond(assignmentId: string, cmd: Record<string, unknown>, ok: string) {
    if (guard.current.has(assignmentId)) return;
    guard.current.add(assignmentId);
    setPending((p) => new Set(p).add(assignmentId));
    setResults((r) => { const n = { ...r }; delete n[assignmentId]; return n; });
    try {
      const r = await mutations.run({
        key: intentKey(cmd), label: String(cmd.op) === "call.acknowledge" ? "Acknowledge the call" : "Answer the invitation",
        url: `/api/events/${encodeURIComponent(eventId)}/readiness`, method: "POST", body: cmd, confirms: (j) => (j as { ok?: boolean } | null)?.ok === true, okMessage: ok,
        check: async () => {
          const { ok: good, json } = await boundedRead(`/api/events/${encodeURIComponent(eventId)}/me`);
          const mine = ((json as { assignments?: Assignment[] } | null)?.assignments ?? []).find((a) => a.id === cmd.assignmentId);
          if (!good || !mine) return "Couldn't read your call. This still doesn't tell us whether it was applied.";
          const done = String(cmd.op) === "call.acknowledge" ? mine.acknowledgedVersion === cmd.callVersion : mine.response === cmd.response;
          return done ? "The server shows your answer: it was applied." : "The server does not show your answer now. It may still arrive, or it may not have been applied.";
        },
      });
      if (!alive.current) return; // another account or event is on screen: nothing from this answer is shown or toasted there (the request itself was already sent and is not cancelled)
      if (r.kind === "ok") { toast.success(ok); setResults((x) => ({ ...x, [assignmentId]: { ok: true, text: ok } })); }
      else {
        const changed = r.kind === "refused" && (r.code === "call_changed" || r.code === "conflict");
        setResults((x) => ({ ...x, [assignmentId]: { ok: false, text: changed ? "" : r.message, changed } }));
        if (changed) { setAwaiting((a) => ({ ...a, [assignmentId]: { baseVersion: Number(cmd.callVersion), failed: null } })); void loadRef.current(); }
        else toast.error(r.message);
      }
    } finally {
      guard.current.delete(assignmentId);
      if (alive.current) setPending((p) => { const n = new Set(p); n.delete(assignmentId); return n; });
    }
  }

  const cached = st.phase === "error" ? st.cached : null;
  const view = st.phase === "ready" ? st.data : cached?.data ?? null;
  const fresh = st.phase === "ready" && !st.stale;
  const deviceNow = useNowMs(30_000);
  // Ages are judged on the server's clock as of the last answer; an offline copy keeps counting from when it was saved.
  const nowMs = view ? Date.parse(view.serverNow) + (st.phase === "ready" ? Math.max(0, deviceNow - st.at) : deviceNow - (cached?.at ?? deviceNow)) : deviceNow;
  const resultFor = (id: string): Result | undefined => {
    const r = results[id];
    if (!r?.changed) return r;
    const w = awaiting[id];
    if (w?.failed) return { ok: false, text: `This call changed since you opened it. Your answer was NOT recorded. The current details could not be fetched yet (${w.failed}). The details above are the old ones and this call can't be answered until you Try again and they arrive.` };
    if (w) return { ok: false, text: "This call changed since you opened it. Your answer was NOT recorded. Fetching the current details… the details above are the old ones until they arrive." };
    return { ok: false, text: "This call changed since you opened it. Your answer was NOT recorded. The current details are now shown above. Read them, then answer again if you still can." };
  };
  const canAct = st.phase === "ready"; // a cached copy is read-only: nothing is answered from an old copy, and nothing is queued
  const asg = (id: string) => view?.assignments.find((x) => x.id === id);
  const others = view ? view.calls.filter((c) => c.assignmentId !== view.next?.assignmentId) : [];

  return (
    <main className="min-h-screen bg-background flex flex-col">
      {shell}
      <div className="flex-1 w-full min-w-0 max-w-xl mx-auto px-[min(1rem,5vw)] py-5 flex flex-col gap-5">
        <MutationScope value={mutations}><MutationNotices /></MutationScope>
        {st.phase === "loading" && <LoadingState title="Loading your call…" />}
        {st.phase === "refused" && <ErrorState title="No access" body="You don't have access to this event (you may be signed out, or your access was removed). Nothing from an earlier session is shown." onRetry={() => void load()} retryLabel="Check again" />}
        {st.phase === "disabled" && <EmptyState title="Calls aren't set up on this database yet" body="Nothing is recorded as your call." />}
        {st.phase === "error" && !cached && <ErrorState title="Couldn't load your call" body={`${st.why} This is not “no call”. Check your connection and try again.`} onRetry={() => void load()} />}
        {st.phase === "error" && cached && <p role="status" className={`text-console-meta text-status-orange ${WRAP}`} data-offline-age>Couldn&apos;t reach the server ({st.why}). This is the copy saved {ageLabel((deviceNow - cached.at) / 60_000)} ago and it may be out of date. You can read it but not answer from it. <button type="button" className="underline cursor-pointer" onClick={() => void load()}>Try again</button></p>}
        {st.phase === "ready" && st.stale && <p role="alert" className={`text-console-meta text-status-orange ${WRAP}`} data-stale>Couldn&apos;t refresh your call ({st.stale}). This is what the server showed at {new Date(st.at).toLocaleTimeString()} and it may have changed. If you answer, you will be told if the call is different. <button type="button" className="underline cursor-pointer" onClick={() => void load()}>Try again</button></p>}
        {fresh && st.phase === "ready" && <p className={`text-console-meta text-muted-2 ${WRAP}`} data-read-at>Up to date as of {new Date(st.at).toLocaleTimeString()}.</p>}
        {view && (
          <>
            {!view.linked && <EmptyState title="No call is linked to your account" body="Ask whoever runs the event to link your name on the crew list to this account. Essentials are below." />}
            {view.linked && !view.next && <EmptyState title="You have no upcoming call" body="Nothing is assigned to you, or every call you had has been released." />}
            {view.linked && <MyInsight eventId={eventId} calls={view.calls} appearances={view.appearances} nowMs={nowMs} changed={Object.values(view.callChanges ?? {}).map((c) => ({ sentence: c.sentence }))} />}
            {view.next && <NextCallCard eventId={eventId} detail={view.callChanges?.[view.next.assignmentId]} n={view.next} a={asg(view.next.assignmentId)} clock={clock} canAct={canAct} paused={!!awaiting[view.next.assignmentId]} busy={pending.has(view.next.assignmentId)} result={resultFor(view.next.assignmentId)} respond={respond} nowMs={nowMs} />}
            {view.appearances.length > 0 && (
              <section aria-label="Your appearances" className="flex flex-col gap-2">
                <h2 className="text-console-md text-primary">Your appearances</h2>
                <ul className="flex flex-col gap-2">
                  {view.appearances.map((p) => (
                    <li key={p.assignmentId} className="rounded-panel border border-line-soft px-[min(1rem,5vw)] py-3 flex flex-col gap-0.5" data-my-appearance={p.assignmentId}>
                      <span className={`text-console-sm text-primary ${WRAP}`}>{p.cueTitle}{p.showLabel ? ` · ${p.showLabel}` : ""}</span>
                      <span className={`text-console-meta text-muted ${WRAP}`}>{p.start ? whenLabel(p.start, clock) : "time not set"}</span>
                      <span className={`text-console-meta text-muted-2 ${WRAP}`}>Stage: {p.stage ?? "not set"} · Mic: {p.mic ?? "none noted"} · Escort: {p.escort ?? "none named"} · Script version: {p.scriptVersion ?? "not set"}{p.holding ? ` · Wait in: ${p.holding}` : ""}{p.transition ? ` · Before you: ${p.transition}` : ""}{p.directions ? ` · Directions: ${p.directions}` : ""}{p.media ? ` · Media: ${p.media.name} v${p.media.version}${p.media.approved ? "" : " (not approved yet)"}` : ""}</span>
                      <span className={`text-console-meta text-muted-2 ${WRAP}`} data-steps-done>Done now: {p.stepsDone.length ? p.stepsDone.join(", ").replace(/_/g, " ") : "nothing yet"}</span>
                      {p.stepsNotCurrent.length > 0 && <span className={`text-console-meta text-status-orange ${WRAP}`} data-steps-not-current>Not counted now: {p.stepsNotCurrent.map((x) => `${x.stage.replace(/_/g, " ")} (${x.state === "flagged" ? "flagged" : x.state === "stale" ? "out of date" : "changed"}${x.why ? `: ${x.why}` : ""})`).join("; ")}</span>}
                    </li>
                  ))}
                </ul>
              </section>
            )}
            {others.length > 0 && (
              <section aria-label="Your other calls" className="flex flex-col gap-2">
                <h2 className="text-console-md text-primary">Your other calls</h2>
                <ul className="flex flex-col gap-2">
                  {others.map((c) => <OtherCall key={c.assignmentId} c={c} a={asg(c.assignmentId)} detail={view.callChanges?.[c.assignmentId]} clock={clock} canAct={canAct} paused={!!awaiting[c.assignmentId]} busy={pending.has(c.assignmentId)} result={resultFor(c.assignmentId)} respond={respond} />)}
                </ul>
              </section>
            )}
            <section aria-label="Essentials" className="flex flex-col gap-2">
              <h2 className="text-console-md text-primary">Essentials</h2>
              <EssentialsList essentials={view.essentials} assetName={(id) => view.essentials.find((e) => e.assetId === id)?.asset ?? null} />
            </section>
          </>
        )}
      </div>
    </main>
  );
}

type Respond = (assignmentId: string, c: Record<string, unknown>, ok: string) => Promise<void>;
type Detail = { sentence: string; reackRequired: boolean; changes: string[] };

/** The buttons for ONE call. Each carries THAT assignment and the call version this screen shows. */
function CallActions({ n, a, canAct, paused, busy, respond, size }: { paused: boolean; n: { responseOwed: "accept" | "acknowledge" | null; role: string }; a: Assignment | undefined; canAct: boolean; busy: boolean; respond: Respond; size: "lg" | "sm" }) {
  if (!a || !n.responseOwed) return null;
  const off = busy || !canAct || paused;
  const why = !canAct ? "This is an old copy, so it can't be answered. Reload first." : paused ? "Answering this call is paused until its current details have arrived." : null;
  const answer = (response: "accepted" | "declined", ok: string) => () => void respond(a.id, { op: "call.respond", assignmentId: a.id, response, callVersion: a.callVersion }, ok);
  return (
    <>
      <div className="flex min-w-0 flex-wrap gap-2 mt-1">
        {n.responseOwed === "accept" && (
          <>
            <Button variant="primary" size={size} className={WRAP_BTN} disabled={off} aria-label={size === "sm" ? `Accept: ${n.role}` : undefined} onClick={answer("accepted", "Accepted.")}>Accept</Button>
            <Button variant="ghost" size={size} className={WRAP_BTN} disabled={off} aria-label={size === "sm" ? `Decline: ${n.role}` : undefined} onClick={answer("declined", "Declined.")}>Decline</Button>
          </>
        )}
        {n.responseOwed === "acknowledge" && a.issuedVersion !== null && (
          <Button variant="primary" size={size} className={WRAP_BTN} disabled={off} aria-label={size === "sm" ? `Acknowledge: ${n.role}` : undefined} onClick={() => void respond(a.id, { op: "call.acknowledge", assignmentId: a.id, callVersion: a.issuedVersion as number }, "Acknowledged.")}>I acknowledge this call</Button>
        )}
      </div>
      {why && <p className={`text-console-meta text-muted-2 ${WRAP}`}>{why}</p>}
    </>
  );
}
const ResultLine = ({ result }: { result?: Result }) => result ? <p role={result.ok ? "status" : "alert"} className={`text-console-sm ${WRAP} ${result.ok ? "text-status-green" : "text-status-orange"}`} data-call-result>{result.text}</p> : null;

/** A call that is not the next one: its own time, place, state and answer, so a later invitation never waits for an earlier call to go away. */
function OtherCall({ c, a, detail, clock, canAct, paused, busy, result, respond }: { c: NextCall; a: Assignment | undefined; detail?: Detail; clock: ReturnType<typeof useEventClock>; canAct: boolean; paused: boolean; busy: boolean; result?: Result; respond: Respond }) {
  return (
    <li className="rounded-panel border border-line-soft bg-card/50 px-[min(1rem,5vw)] py-3 flex min-w-0 flex-col gap-1" data-other-call={c.assignmentId} data-call-state={c.state}>
      <p className={`text-console-sm text-primary ${WRAP}`}>{c.role}{c.department ? ` · ${c.department}` : ""}</p>
      <p className={`text-console-meta text-muted ${WRAP}`}>{whenLabel(c.callTime, clock)} · {c.callLocation ?? "place not set"}</p>
      <p className={`text-console-meta text-muted-2 ${WRAP}`}>Release: {whenLabel(c.releaseTime, clock)}</p>
      <div className="flex flex-wrap items-center gap-2"><Badge className="min-w-0 max-w-full [overflow-wrap:anywhere]" tone={c.state === "acknowledged" ? "green" : c.state === "declined" ? "red" : "orange"}>{CALL_LABEL[c.state]}</Badge></div>
      {c.change && <p role="status" className={`text-console-meta text-status-orange ${WRAP}`} data-change>{c.change}</p>}
      {detail && <ul className={`text-console-meta text-muted ${WRAP}`} data-change-detail>{detail.changes.map((x) => <li key={x} className={WRAP}>{x}</li>)}<li className="text-primary">{detail.reackRequired ? "Please acknowledge the new call." : "No new acknowledgement is needed."}</li></ul>}
      {c.responseOwed && <p className={`text-console-meta text-accent ${WRAP}`} data-response-owed={c.responseOwed}>Needed from you: {c.responseOwed === "accept" ? "accept or decline" : "acknowledge this call"}.</p>}
      <CallActions n={c} a={a} canAct={canAct} paused={paused} busy={busy} respond={respond} size="sm" />
      <ResultLine result={result} />
    </li>
  );
}

function NextCallCard({ eventId, n, a, clock, canAct, paused, busy, result, respond, nowMs, detail }: { eventId: string; detail?: Detail; n: NextCall; a: Assignment | undefined; clock: ReturnType<typeof useEventClock>; canAct: boolean; paused: boolean; busy: boolean; result?: Result; respond: Respond; nowMs: number }) {
  const needed = a ? responseNeeded(a) : null;
  const inMin = n.callTime ? Math.round((Date.parse(n.callTime) - nowMs) / 60_000) : null;
  return (
    <section aria-label="Your next call" className="rounded-panel border border-accent/40 bg-card px-[min(1.25rem,6.25vw)] py-4 flex min-w-0 flex-col gap-2" data-next-call={n.assignmentId}>
      <p className="text-console-label uppercase tracking-wide text-muted-2">Your next call</p>
      <h2 className={`text-console-lg text-primary ${WRAP}`}>{n.role}{n.department ? ` · ${n.department}` : ""}</h2>
      <p className={`text-console-md text-primary tnum ${WRAP}`}>{whenLabel(n.callTime, clock)}</p>
      {inMin !== null && <p className="text-console-meta text-muted-2">{inMin >= 0 ? `in ${ageLabel(inMin)}` : `${ageLabel(-inMin)} ago`}</p>}
      <p className={`text-console-sm text-muted ${WRAP}`}>Report to: <strong className="text-primary">{n.callLocation ?? "place not set"}</strong></p>
      <p className={`text-console-sm text-muted ${WRAP}`}>Release: {whenLabel(n.releaseTime, clock)}</p>
      {n.change && <p role="status" className={`text-console-sm text-status-orange ${WRAP}`} data-change>{n.change}</p>}
      {detail && <ul className={`text-console-sm text-muted ${WRAP}`} data-change-detail>{detail.changes.map((c) => <li key={c} className={WRAP}>{c}</li>)}<li className="text-primary">{detail.reackRequired ? "Please acknowledge the new call." : "No new acknowledgement is needed."}</li></ul>}
      <div className="flex items-center gap-2 flex-wrap"><Badge className="min-w-0 max-w-full [overflow-wrap:anywhere]" tone={n.state === "acknowledged" ? "green" : n.state === "declined" ? "red" : "orange"}>{CALL_LABEL[n.state]}</Badge></div>
      <a className={`text-console-meta underline text-muted ${WRAP}`} href={`/api/events/${encodeURIComponent(eventId)}/me/calendar`} data-calendar>Add my calls to a calendar (.ics). This doesn&apos;t accept them.</a>
      {needed && n.responseOwed && <p className={`text-console-sm text-accent ${WRAP}`} data-response-owed={n.responseOwed}>Needed from you: {n.responseOwed === "accept" ? "accept or decline" : "acknowledge this call"}.</p>}
      <CallActions n={n} a={a} canAct={canAct} paused={paused} busy={busy} respond={respond} size="lg" />
      <ResultLine result={result} />
    </section>
  );
}
