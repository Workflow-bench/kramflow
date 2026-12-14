// Browser Back for the cue sheet's Add/Edit cue modal (KF-053).
//
// While the editor is open it owns exactly one history entry, pushed on top
// of the Plan entry with the same URL, so the first Back lands back on Plan
// instead of leaving it:
//   - open: push { kfCueEditor: { key, token } } at the current URL. Next's
//     patched pushState merges its own router fields into the state, so the
//     URL, query (?session=), hash and Next's tree are untouched. If the
//     current entry already is this editor's (a React dev double effect, or
//     a remount), it's adopted instead of pushing again.
//   - Back while clean: the entry is gone; tell the page to close the modal.
//   - Back while protected (unsaved, saving, or unknown outcome): re-push the
//     entry once — popstate can't be cancelled, so this is how the user stays
//     on Plan — and ask the page to show its existing discard dialog. A
//     further Back while that dialog is open re-pushes again, so there's
//     never a second prompt and never more than one owned entry.
//   - several entries back at once while protected (Back held down and an
//     older entry picked, or two presses before the first one is handled):
//     the current entry is then another page, so nothing is pushed there.
//     Walk forward, one entry at a time, to the owned entry. A jump to another
//     document raises no popstate; the page's beforeunload warning covers that.
//   - the router must not see a Back that a protected editor answers: it can
//     unmount the page before a listener added after its own has run. So this
//     module adds one window listener when it is first loaded (the root layout
//     imports it), ahead of the router's, and stops those pops there.
//   - normal close (Cancel, X, Escape, backdrop, save, Discard): if the owned
//     entry is still current, step back over it so the next Back isn't a
//     dead step. Our own steps are recognised by the popstate handler.
//   - inactive entries (KF002-M1): a marker with no open editor — left by a
//     reload on it, or reached again with Forward/Back after the editor
//     closed — is stepped over once. Markers only ever sit directly above
//     their own Plan entry (same URL), so this never skips a real
//     destination, and a closed editor is never reopened from history.
//   - asynchronous traversal (KF002-M2): history.back() lands later. Steps
//     still in flight are tracked per window (surviving an owner remount),
//     an editor opened meanwhile is opened only after that step lands, and
//     an entry being stepped over is never adopted.
// Nothing else is intercepted: links, router.push and other routes behave as
// before, and Next.js's own history state is never replaced.

import { isLeaving } from "@/lib/auth/leaving";
import { trace } from "@/lib/auth/trace";

export const EDITOR_STATE_KEY = "kfCueEditor";

export interface EditorEntry {
  key: string;
  token: string;
}

export interface HistoryLike {
  readonly state: unknown;
  pushState(data: unknown, unused: string, url?: string | URL | null): void;
  back(): void;
  forward(): void;
}

export interface PopEventLike {
  stopImmediatePropagation(): void;
}

export interface WindowLike {
  history: HistoryLike;
  location: { href: string };
  addEventListener(type: "popstate", listener: (event: PopEventLike) => void): void;
  removeEventListener(type: "popstate", listener: (event: PopEventLike) => void): void;
}

export interface EditorHistoryCallbacks {
  /** Is the open editor protected right now (unsaved, saving, unknown)? */
  isProtected: () => boolean;
  /** Back left a clean editor's entry: close the modal (history already moved). */
  onBackClose: () => void;
  /** Back on a protected editor: the entry was restored; show the discard decision. */
  onBackProtected: () => void;
}

function entryOf(state: unknown): EditorEntry | null {
  if (!state || typeof state !== "object") return null;
  const value = (state as Record<string, unknown>)[EDITOR_STATE_KEY];
  if (!value || typeof value !== "object") return null;
  const { key, token } = value as Record<string, unknown>;
  return typeof key === "string" && typeof token === "string" ? { key, token } : null;
}

let tokenSeq = 0;

/** Live owners of the real window, asked in turn whether a pop is theirs to answer before anyone else sees it. */
const early = new Set<(event: PopEventLike) => boolean>();
if (typeof window !== "undefined") window.addEventListener("popstate", (event) => { for (const answer of [...early]) if (answer(event)) return; });

// Consumption in flight, shared by every owner on the same window. history.back()
// is asynchronous: both the traversal and its popstate arrive later. This
// survives an owner being disposed and replaced (React remount) while a
// traversal is pending, so the next owner still recognises that pop as ours.
interface SharedTraversal {
  /** Our own history.back() calls whose popstate hasn't arrived yet. */
  pending: number;
  /** Tokens of marker entries we are stepping back over. Never adopted. */
  tokens: Set<string>;
  /** Tokens of entries a live owner holds. Another owner never steps over them. */
  held: Set<string>;
}
const sharedByWindow = new WeakMap<WindowLike, SharedTraversal>();
function sharedFor(win: WindowLike): SharedTraversal {
  let shared = sharedByWindow.get(win);
  if (!shared) {
    shared = { pending: 0, tokens: new Set(), held: new Set() };
    sharedByWindow.set(win, shared);
  }
  return shared;
}

/** How long to wait for one of our own traversals before assuming its pop was missed. */
const MISSED_POP_MS = 1500;

export class EditorHistoryOwner {
  private owned: (EditorEntry & { url: string }) | null = null;
  /** An editor opened while one of our traversals was still in flight. */
  private pendingOpen: string | null = null;
  /** Walking forward to the owned entry after Back jumped past it. */
  private restoring = false;
  /** The editor closed during that walk: give the entry back once it is reached. */
  private closeAfterRestore = false;
  private readonly shared: SharedTraversal;
  private readonly onPop = (event: PopEventLike) => this.handlePop(event);
  private readonly onEarlyPop = (event: PopEventLike) => {
    if (this.shared.pending > 0 || !this.owned) return false;
    if (!this.restoring && (entryOf(this.win.history.state)?.token === this.owned.token || !this.cb.isProtected())) return false;
    event.stopImmediatePropagation(); // no later listener, the router's included, sees this pop
    this.handlePop(event);
    return true;
  };
  private timers = new Set<ReturnType<typeof setTimeout>>();

  constructor(private readonly win: WindowLike, private readonly cb: EditorHistoryCallbacks) {
    this.shared = sharedFor(win);
    win.addEventListener("popstate", this.onPop);
    early.add(this.onEarlyPop);
    // A marker can be current with no editor open: the page was reloaded (or
    // remounted) on it. Checked a tick later so a remount that is about to
    // adopt an open editor's marker isn't disturbed.
    this.later(() => this.skipInactiveMarker(), 0);
  }

  dispose() {
    this.win.removeEventListener("popstate", this.onPop);
    early.delete(this.onEarlyPop);
    if (this.owned) this.shared.held.delete(this.owned.token);
    this.timers.forEach(clearTimeout);
    this.timers.clear();
  }

  /** Editor `key` is open. Idempotent for the same key. */
  open(key: string) {
    if (this.owned?.key === key) { this.closeAfterRestore = false; return; }
    if (this.pendingOpen === key) return;
    if (this.owned) this.close();
    if (this.shared.pending > 0) {
      // Wait for our previous step back to land, then open against the entry
      // that is actually current (see handlePop).
      this.pendingOpen = key;
      this.later(() => this.recoverMissedPop(), MISSED_POP_MS);
      return;
    }
    this.doOpen(key);
  }

  /** The editor closed by any in-app path. */
  close() {
    this.pendingOpen = null; // a deferred open that never happened needs no undo
    if (this.restoring) { this.closeAfterRestore = true; return; }
    const owned = this.owned;
    this.owned = null;
    if (!owned) return;
    this.shared.held.delete(owned.token);
    trace(isLeaving() ? "historyOwner:close:skipped-leaving" : "historyOwner:close");
    if (isLeaving()) return; // the app is on its way to the start page after a confirmed sign-out: a history step of our own would cancel that navigation (net::ERR_ABORTED), so the entry is left as it is
    const current = entryOf(this.win.history.state);
    if (current && current.token === owned.token) this.stepBackOver(current.token);
  }

  get isOwning() {
    return this.owned !== null || this.pendingOpen !== null;
  }

  private doOpen(key: string) {
    const current = entryOf(this.win.history.state);
    if (current && current.key === key && !this.shared.tokens.has(current.token)) {
      this.owned = { ...current, url: this.win.location.href };
      this.shared.held.add(current.token);
      return;
    }
    const entry = { key, token: `${Date.now().toString(36)}-${++tokenSeq}` };
    const url = this.win.location.href;
    this.win.history.pushState({ [EDITOR_STATE_KEY]: entry }, "", url);
    this.owned = { ...entry, url };
    this.shared.held.add(entry.token);
  }

  private stepBackOver(token: string) {
    this.shared.pending++;
    this.shared.tokens.add(token);
    this.win.history.back();
  }

  /** A marker with no open editor is skipped: it sits directly above its own Plan entry. */
  private skipInactiveMarker() {
    if (this.owned || this.pendingOpen || this.shared.pending > 0) return;
    const current = entryOf(this.win.history.state);
    if (current && !this.shared.held.has(current.token)) this.stepBackOver(current.token);
  }

  private handlePop(event: PopEventLike) {
    if (this.shared.pending > 0) {
      this.shared.pending--;
      if (this.shared.pending === 0) this.shared.tokens.clear();
      if (this.shared.pending === 0 && this.pendingOpen) {
        const key = this.pendingOpen;
        this.pendingOpen = null;
        this.doOpen(key);
        return;
      }
      if (!this.owned) this.skipInactiveMarker();
      return;
    }
    const owned = this.owned;
    const current = entryOf(this.win.history.state);
    if (!owned) {
      // Forward/Back onto a closed editor's leftover entry: step over it.
      if (current && !this.pendingOpen && !this.shared.held.has(current.token)) this.stepBackOver(current.token);
      return;
    }
    if (current && current.token === owned.token) {
      if (!this.restoring) return; // e.g. Forward back onto our entry
      event.stopImmediatePropagation();
      this.restoring = false;
      if (this.closeAfterRestore) { this.closeAfterRestore = false; this.close(); }
      else if (this.cb.isProtected()) this.cb.onBackProtected();
      return;
    }
    if (this.restoring || (this.cb.isProtected() && this.win.location.href !== owned.url)) {
      event.stopImmediatePropagation();
      this.restoring = true;
      this.win.history.forward();
      return;
    }
    if (this.cb.isProtected()) {
      this.win.history.pushState({ [EDITOR_STATE_KEY]: { key: owned.key, token: owned.token } }, "", owned.url);
      this.cb.onBackProtected();
      return;
    }
    this.shared.held.delete(owned.token);
    this.owned = null;
    this.cb.onBackClose();
  }

  /** Our traversal's pop never arrived (or arrived before we listened): settle it. */
  private recoverMissedPop() {
    if (!this.pendingOpen) return;
    const current = entryOf(this.win.history.state);
    if (current && this.shared.tokens.has(current.token)) return; // still on the entry being left
    this.shared.pending = 0;
    this.shared.tokens.clear();
    const key = this.pendingOpen;
    this.pendingOpen = null;
    this.doOpen(key);
  }

  private later(fn: () => void, ms: number) {
    const t = setTimeout(() => {
      this.timers.delete(t);
      fn();
    }, ms);
    this.timers.add(t);
  }
}
