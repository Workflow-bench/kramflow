"use client";

import { useCallback, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Printer } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button, LinkButton } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { LoadingState } from "@/components/ui/loading-state";
import { EventShellHeader } from "@/components/operator/event-shell-header";
import { useEventClock, useEventId } from "@/lib/event-context";
import { useConnectionStatus, useEventStore } from "@/lib/store";
import { useSessions, useSessionsLoading } from "@/lib/use-sessions";
import { useReadiness } from "@/lib/use-readiness";
import { buildReadinessView } from "@/lib/readiness-view";
import { buildScriptView, cueTimeLabel, worstState } from "@/lib/script-view";
import { STATE_LABEL } from "@/lib/domain/requirements";
import { StateChip } from "@/components/readiness/parts";
import { useRovingTabs } from "@/lib/use-roving-tabs";
import { useNavPrefs } from "@/lib/nav/use-nav-prefs";
import { MutationNotices, MutationScope, useCreateMutations } from "@/components/cue-sheet/mutation-context";
import { FormHistoryProvider } from "@/components/readiness/form-history";
import { useFormDraft } from "@/components/readiness/use-form-draft";
import { useToast } from "@/components/ui/toast";
import { CueScriptBlocks, ScriptEditorDialog, ScriptLoadNote, newScriptDraft, scriptDraftDirty, useScriptBlocks, type LateConfirm, type ScriptDraft } from "@/components/readiness/script-blocks-panel";
import { DEFAULT_WPM } from "@/lib/domain/script-blocks";
import { useCanEdit } from "@/lib/event-context";

// Script / detail view (KF-400). The same cues as the plan, with the same ids and the same instructions, laid out as a document. It has no
// copy of anything: edit a cue in Plan and this changes with it. The markers come from the one readiness model.
export function ScriptPage() {
  const eventId = useEventId();
  const { userId } = useNavPrefs();
  // Everything this page holds in memory (typed script text, unanswered saves, the loaded blocks) belongs to ONE event and ONE signed-in account.
  // A different event or account, or signing out, starts a fresh page: nothing is carried over and nothing is handed to the next person.
  return (
    <FormHistoryProvider key={`${eventId}|${userId ?? ""}`}>
      <ScriptPageInner eventId={eventId} userId={userId} />
    </FormHistoryProvider>
  );
}

function ScriptPageInner({ eventId, userId }: { eventId: string; userId: string | null }) {
  const clock = useEventClock();
  const sessions = useSessions();
  const loading = useSessionsLoading();
  const connection = useConnectionStatus();
  const { state } = useEventStore();
  const { load } = useReadiness(eventId);
  const [showId, setShowId] = useState<string | null>(null);
  const canEdit = useCanEdit();
  const { load: scriptLoad, read: rereadScript } = useScriptBlocks(eventId, userId);
  const [wpm, setWpm] = useState(DEFAULT_WPM);
  const [layout, setLayout] = useState<"stacked" | "side">("stacked");
  const form = useFormDraft<ScriptDraft>(scriptDraftDirty);
  const toast = useToast();
  // Unanswered script saves are kept by the PAGE, so closing the editor or discarding its text neither forgets them nor frees a fresh copy of the same change.
  const lateRef = useRef<LateConfirm>((a) => toast.success(a ? `${a.label}: the server confirmed it.` : "A change you made earlier was confirmed by the server."));
  const mutations = useCreateMutations((a) => { void rereadScript(); lateRef.current(a ? { key: a.key, label: a.label } : null); });
  // KF-401: switching layout keeps the same cue in view. The first cue on screen is remembered before the switch and scrolled back after it.
  const anchor = useRef<string | null>(null);
  const switchLayout = (next: "stacked" | "side") => {
    const first = Array.from(document.querySelectorAll<HTMLElement>("[data-cue]")).find((el) => el.getBoundingClientRect().bottom > 80);
    anchor.current = first?.dataset.cue ?? null;
    setLayout(next);
  };
  useLayoutEffect(() => {
    if (anchor.current) document.querySelector<HTMLElement>(`[data-cue="${CSS.escape(anchor.current)}"]`)?.scrollIntoView({ block: "start" });
    anchor.current = null;
  }, [layout]);
  const shows = useMemo(() => buildScriptView(sessions), [sessions]);
  const shown = shows.find((s) => s.id === (showId ?? state.activeSessionId)) ?? shows[0];
  const showIds = useMemo(() => shows.map((s) => s.id), [shows]);
  const showTabId = useCallback((id: string) => `script-show-tab-${id}`, []);
  const tabKeys = useRovingTabs<string>({ ids: showIds, value: shown?.id ?? "", onChange: setShowId, domId: showTabId });
  const view = useMemo(
    () => (load.kind === "ready" ? buildReadinessView(load.snap, sessions, { showId: state.activeSessionId || null, currentOrder: state.progressBySession[state.activeSessionId]?.currentOrder ?? null }, Date.parse(load.snap.serverNow)) : null),
    [load, sessions, state.activeSessionId, state.progressBySession]
  );
  const basis = load.kind === "ready" ? load.snap.basis : null;
  const basisText = !basis ? null : basis.status === "matches" ? `Matches issued version ${basis.versionNumber}.` : basis.status === "changed" ? `Draft with edits since issued version ${basis.versionNumber}.` : basis.status === "none" ? "Nothing has been issued: this is a draft." : "Issued versions aren't available on this database.";

  return (
    <MutationScope value={mutations}>
    <main className="min-h-screen bg-background flex flex-col print:bg-white">
      <div className="print:hidden"><EventShellHeader title="Script" connectionStatus={connection} /></div>
      <div className="flex-1 w-full max-w-3xl mx-auto px-4 sm:px-6 py-5 flex flex-col gap-5">
        <div className="flex items-center justify-between gap-3 flex-wrap print:hidden">
          <p className="text-console-meta text-muted-2 max-w-[60ch]">The same cues as the plan, with the same instructions, as a document. Edit a cue in Plan and it changes here: there is no separate copy to fall behind.</p>
          <div className="flex flex-wrap items-center gap-2 min-w-0 max-w-full">
            <Button variant="secondary" aria-pressed={layout === "side"} onClick={() => switchLayout(layout === "side" ? "stacked" : "side")}>{layout === "side" ? "Stacked layout" : "Side-by-side layout"}</Button>
            <label className="flex w-full sm:w-auto flex-wrap items-center gap-x-1 gap-y-0.5 text-console-meta text-muted-2">Reading rate<input aria-label="Reading rate in words per minute" type="number" min={60} max={260} value={wpm} onChange={(e) => setWpm(Number(e.target.value) || DEFAULT_WPM)} className="w-16 rounded-control border border-line bg-background px-1 text-console-sm" />wpm</label>
            <Button variant="secondary" onClick={() => window.print()}><Printer className="h-4 w-4" strokeWidth={2} /> Print</Button>
            <LinkButton href={`/e/${eventId}/operator/cue-sheet`} variant="ghost">Edit in Plan</LinkButton>
          </div>
        </div>
        {loading && sessions.length === 0 ? <LoadingState title="Loading the plan…" /> : !shown ? <EmptyState title="No show yet" body="Add a show and cues in Plan." /> : (
          <>
            {shows.length > 1 && (
              <div role="tablist" aria-label="Shows" onKeyDown={tabKeys.onKeyDown} className="flex gap-1 overflow-x-auto print:hidden">
                {shows.map((s) => (<button key={s.id} type="button" role="tab" id={showTabId(s.id)} aria-selected={s.id === shown.id} aria-controls="script-panel" tabIndex={tabKeys.tabIndexFor(s.id)} onClick={() => setShowId(s.id)} className={`shrink-0 px-3 py-2 text-console-sm border-b-2 cursor-pointer min-h-[2.75rem] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent ${s.id === shown.id ? "border-accent text-primary" : "border-transparent text-muted hover:text-primary"}`}>{s.label}</button>))}
              </div>
            )}
            <div id="script-panel" role={shows.length > 1 ? "tabpanel" : undefined} aria-labelledby={shows.length > 1 ? showTabId(shown.id) : undefined} className="flex flex-col gap-5">
            <header className="flex flex-col gap-1">
              <h1 className="text-console-lg text-primary print:text-black">{shown.label}</h1>
              {basisText && <p className="text-console-meta text-muted-2" data-basis>{basisText}</p>}
            </header>
            <ol className="flex flex-col gap-4">
              {shown.cues.map((c) => {
                const states = view ? view.active.filter((r) => ((r.scope.level === "cue" && r.scope.id === c.id) || (r.scope.level === "section" && r.scope.id !== null && r.scope.id === view.cues[c.id]?.sectionId)) && r.criticality !== "optional").map((r) => view.evals.get(r.id)!.state) : [];
                const worst = worstState(states);
                return (
                  <li key={c.id} id={`cue-${c.id}`} data-cue={c.id} className="rounded-panel border border-line-soft px-4 py-3 flex flex-col gap-1.5 break-inside-avoid print:border-black">
                    <div className="flex items-baseline gap-2 flex-wrap">
                      <span className="text-console-md text-muted-2 tnum">{c.order}.</span>
                      <h2 className="text-console-md text-primary print:text-black">{c.title}</h2>
                      {c.itemCode && <Badge tone="muted">{c.itemCode}</Badge>}
                      {c.status !== "confirmed" && <Badge tone={c.status === "cut" ? "red" : "orange"}>{c.status}</Badge>}
                      {worst && worst !== "ready" && <span className="print:hidden"><StateChip state={worst} /></span>}
                    </div>
                    {c.kicker && <p className="text-console-sm text-muted">{c.kicker}</p>}
                    <p className="text-console-meta text-muted-2" data-cue-time={cueTimeLabel(c.start, clock.timeFormat, clock.timezone).kind}>{cueTimeLabel(c.start, clock.timeFormat, clock.timezone).text}{c.durationMinutes ? ` · ${c.durationMinutes} min` : ""}{c.presenter ? ` · ${c.presenter}` : ""}</p>
                    <div className={layout === "side" ? "grid gap-4 md:grid-cols-2" : "flex flex-col gap-1.5"}>
                      <div>
                        {c.lines.length > 0 ? (
                          <dl className="grid grid-cols-[7.5rem_1fr] gap-x-3 gap-y-1 text-console-sm">
                            {c.lines.map((l) => (<div key={l.label} className="contents"><dt className="text-muted-2">{l.label}</dt><dd className="text-primary whitespace-pre-wrap print:text-black">{l.text}</dd></div>))}
                          </dl>
                        ) : <p className="text-console-meta text-muted-2">No instructions on this cue.</p>}
                      </div>
                      <div>
                        {scriptLoad.s === "ready" && <CueScriptBlocks blocks={scriptLoad.blocks.filter((b) => b.cueId === c.id)} manager={scriptLoad.manager} wpm={wpm} plannedMinutes={c.durationMinutes} />}
                        {canEdit && scriptLoad.s === "ready" && <button type="button" className="print:hidden mt-1 text-console-meta underline cursor-pointer text-muted" onClick={() => form.start(newScriptDraft(c.id, c.title))}>Edit script</button>}
                      </div>
                    </div>
                    {worst && worst !== "ready" && <p className="text-console-meta text-muted-2 print:hidden">Readiness: {STATE_LABEL[worst]}. See Readiness for the cause and the owner.</p>}
                  </li>
                );
              })}
            </ol>
            </div>
          </>
        )}
      </div>
      <ScriptLoadNote load={scriptLoad} onRetry={() => void rereadScript()} />
      {!form.draft && <div className="print:hidden"><MutationNotices /></div>}
      {form.draft && scriptLoad.s === "ready" && <ScriptEditorDialog form={form} eventId={eventId} blocks={scriptLoad.blocks} onChanged={() => void rereadScript()} lateRef={lateRef} />}
    </main>
    </MutationScope>
  );
}
