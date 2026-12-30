"use client";

import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { SectionHeader } from "@/components/ui/section-header";
import { DEFAULT_PINNED, DESTINATIONS, PERSISTENT } from "@/lib/nav/destinations";
import { sameIds } from "@/lib/nav/nav-prefs";
import { useNavWorkspace, type NavWorkspace } from "@/lib/nav/use-nav-workspace";
import { DESTINATION_ICON } from "@/components/operator/nav-icons";
import { cn } from "@/lib/utils";

// Settings → Navigation. A PERSONAL presentation preference, for every signed-in member of the event (not event administration, not a
// permission): which tools sit on your navigation bar. Everything else is always in More, and Remote is always beside the bar (it is not a
// choice here), so nothing here removes a feature. It is kept in this browser for your account (lib/nav/nav-prefs.ts) and says so ONCE.
// Changes are a draft until "Save navigation"; "Revert to saved choices" drops the draft; "Reset selection to defaults" only changes the draft;
// none of them touches the event, the plan, sessions, runs, the account or any server, and none writes until Save.
//
// The draft, the status lines and the saved-choice baseline live in the workspace (lib/nav/use-nav-workspace.ts), held by the Settings page
// above its section switcher; a panel mounted on its own keeps its own.
export function NavigationPrefsPanel({ workspace }: { workspace?: NavWorkspace } = {}) {
  const own = useNavWorkspace("self");
  const w = workspace ?? own;
  const waiting = w.status === "waiting";
  const pinnable = DESTINATIONS.filter((d) => d.pinnable);
  const labelOf = (ids: readonly string[]) => DESTINATIONS.filter((d) => ids.includes(d.id)).map((d) => d.label).join(", ");
  const atDefaults = sameIds(w.shown, DEFAULT_PINNED);
  const canSave = w.dirty && !waiting && !w.conflict && w.status !== "unreadable";
  // The review block: what is stored NOW, when it differs from where editing started or a Save of ours has no confirmed result.
  const review = (w.conflict || !!w.attempted) && w.status !== "unreadable";
  const draftIsStored = (w.status === "saved" || w.status === "missing") && sameIds(w.shown, w.saved);
  const storedWords = w.status === "missing" ? `no saved shortcuts, so the four defaults apply (${labelOf(w.saved)})` : w.status === "recovered" ? "a value that can't be used" : labelOf(w.saved);

  return (
    <section aria-labelledby="nav-prefs-h" className="flex flex-col gap-5" data-navigation-prefs data-nav-store={w.status}>
      <div>
        <SectionHeader id="nav-prefs-h" title="Navigation" description="Choose shortcuts for your navigation. Other tools are always available in More." />
        <p className="mt-1 text-console-meta text-muted-2" data-nav-prefs-scope>
          {waiting
            ? "Waiting for your sign-in to be confirmed. The choices below are unavailable until then; the four defaults are shown."
            : "Your account, this browser: these apply in every event here, aren't synced to other devices, and never change what teammates see or what you are allowed to do."}
        </p>
      </div>

      {w.status === "unreadable" && (
        <div role="status" className="rounded-panel border border-status-orange/30 bg-card px-fit-4 py-3 text-console-sm text-status-orange" data-nav-unreadable>
          <p>Your saved shortcuts couldn&apos;t be read: this browser is blocking or failing storage access. The four defaults are shown as a fallback. Nothing stored has been changed. Saving is paused while storage can&apos;t be read, so a saved choice is never overwritten unread.</p>
          <div className="mt-2"><Button size="sm" variant="secondary" onClick={w.recheck} data-nav-recheck>Recheck storage</Button></div>
        </div>
      )}
      {w.status === "recovered" && (
        <div role="status" className="rounded-panel border border-status-orange/30 bg-card px-fit-4 py-3 text-console-sm text-status-orange" data-nav-recovered>
          <p>A stored value for your shortcuts can&apos;t be used (it may be damaged or from another version), so the defaults are shown. It hasn&apos;t been changed or erased. Saving replaces it.</p>
          <div className="mt-2"><Button size="sm" variant="secondary" onClick={w.recheck} data-nav-recheck>Recheck storage</Button></div>
        </div>
      )}
      {review && (
        <div role={w.attempted ? "status" : "alert"} className="rounded-panel border border-status-orange/30 bg-card px-fit-4 py-3 text-console-sm text-primary" data-nav-conflict={w.conflict || undefined} data-nav-unconfirmed={w.attempted ? (w.storedMatchesAttempt ? "matches" : "differs") : undefined}>
          <p className="font-semibold">{w.attempted ? "Your last Save has no confirmed result." : "Your saved shortcuts changed while you were editing."}</p>
          {w.attempted ? (
            <p className="mt-1 break-words text-muted">
              Stored now: {storedWords}. {w.storedMatchesAttempt ? "That is the selection you tried to save." : `That is not the selection you tried to save (${labelOf(w.attempted)}).`} Your draft: {labelOf(w.shown)}. A read shows what is stored now, not how it got there. Checking writes nothing.
            </p>
          ) : (
            <p className="mt-1 break-words text-muted">Saved now: {labelOf(w.saved)}. Your draft: {labelOf(w.shown)}. Nothing has been overwritten; choose which to keep, then Save.</p>
          )}
          <div className="mt-2 flex flex-wrap gap-2">
            <Button size="sm" variant="secondary" onClick={w.useSaved} data-nav-use-saved>{!w.attempted ? "Use saved" : draftIsStored ? "Use stored choices" : "Use stored choices and drop my draft"}</Button>
            {w.conflict && !(w.attempted && draftIsStored) && <Button size="sm" variant="secondary" onClick={w.keepMine} data-nav-keep-mine>Keep my choices</Button>}
            {w.attempted && w.status !== "recovered" && <Button size="sm" variant="secondary" onClick={w.recheck} data-nav-recheck>Recheck storage</Button>}
          </div>
        </div>
      )}

      <fieldset className="m-0 min-w-0 border-0 p-0" disabled={waiting} aria-busy={waiting || undefined}>
        <legend className="mb-1 text-console-meta text-muted-2">Shortcuts on your navigation bar</legend>
        <ul className="m-0 list-none divide-y divide-line-soft p-0">
          {pinnable.map((d) => {
            const Icon = DESTINATION_ICON[d.id];
            const checked = w.shown.includes(d.id);
            const locked = !!d.locked;
            return (
              <li key={d.id}>
                <Checkbox
                  checked={checked}
                  disabled={locked || waiting}
                  onChange={() => w.toggle(d.id)}
                  describedBy={locked ? "nav-prefs-locked" : undefined}
                  className={cn("items-start gap-3 py-2", locked && !waiting && "opacity-100 cursor-default")}
                  labelClassName="text-console-sm text-primary"
                  label={<span className="inline-flex items-center gap-2"><Icon className="h-4 w-4 shrink-0 text-muted-2" strokeWidth={2} aria-hidden="true" />{d.label}</span>}
                  description={d.description.includes(": ") ? d.description.split(": ").slice(1).join(": ") : d.description}
                />
              </li>
            );
          })}
        </ul>
        <p id="nav-prefs-locked" className="mt-2 text-console-meta text-muted-2">Settings is always on your bar, so you can always get back to this page.</p>
        <p className="mt-1 text-console-meta text-muted-2" data-nav-prefs-persistent>Remote is always shown beside your navigation, on every screen size, and opens in a new tab. It is not a shortcut you can remove.</p>
      </fieldset>

      <div>
        <p className="mb-1 text-console-meta text-muted-2" id="nav-prefs-preview-h">{w.attempted ? "Preview of your draft (save not confirmed)" : w.dirty ? "Preview of your draft (not saved)" : "Preview of your saved choices"}</p>
        <ul aria-labelledby="nav-prefs-preview-h" className="m-0 flex list-none flex-wrap items-center gap-1 p-0" data-nav-prefs-preview>
          {DESTINATIONS.filter((d) => w.shown.includes(d.id)).map((d) => {
            const Icon = DESTINATION_ICON[d.id];
            return (
              <li key={d.id} className="flex items-center gap-1.5 rounded-control border border-line-soft px-2.5 py-1 text-console-sm text-primary">
                <Icon className="h-3.5 w-3.5" strokeWidth={2} aria-hidden="true" />
                {d.label}
              </li>
            );
          })}
          <li className="rounded-control px-2.5 py-1 text-console-sm text-muted">More</li>
          {PERSISTENT.map((d) => {
            const Icon = DESTINATION_ICON[d.id];
            return (
              <li key={d.id} data-nav-prefs-preview-persistent className="flex items-center gap-1.5 rounded-control border border-line-soft px-2.5 py-1 text-console-sm text-muted">
                <Icon className="h-3.5 w-3.5" strokeWidth={2} aria-hidden="true" />
                {d.label}
                <span className="text-console-meta text-muted-2">(always shown)</span>
              </li>
            );
          })}
        </ul>
        <p className="mt-1 text-console-meta text-muted-2" data-nav-prefs-preview-note>A schematic of the selected shortcuts, not the exact bar at your screen width. If space runs short, the last optional shortcuts move into More in this same order; your choice is kept.</p>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <Button variant="primary" size="md" onClick={w.save} disabled={!canSave} data-nav-save>Save navigation</Button>
        <Button variant="secondary" size="md" onClick={w.revert} disabled={!w.dirty || waiting} data-nav-revert>Revert to saved choices</Button>
        <Button variant="secondary" size="md" onClick={w.reset} disabled={atDefaults || waiting} data-nav-reset>Reset selection to defaults</Button>
        {w.dirty && <span className="text-console-meta text-muted-2" data-nav-prefs-dirty>{w.attempted ? "Save not confirmed" : `Not saved yet${atDefaults ? ": the four defaults, until you Save" : ""}`}</span>}
      </div>
      <div aria-live="polite">
        {w.note && <p role={w.note.kind === "error" ? "alert" : "status"} className={cn("text-console-sm", w.note.kind === "error" ? "text-status-red" : w.note.kind === "saved" ? "text-status-green" : "text-muted")} data-nav-note={w.note.kind}>{w.note.text}</p>}
      </div>
    </section>
  );
}
