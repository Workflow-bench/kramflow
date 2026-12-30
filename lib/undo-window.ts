// A pausable one-shot deadline. The cue sheet owns the Undo window with one of these, not the toast: closing, hiding, replacing or pausing a toast can therefore never
// shorten the time the operator was promised, and the DELETE is sent only when this deadline passes (KF-04).

export interface UndoWindow {
  /** Stop the clock, keeping what is left. No effect when paused, settled or cancelled. */
  pause(): void;
  /** Start the clock again from what was left. No effect unless paused. */
  resume(): void;
  /** Settle without firing (Undo was pressed). */
  cancel(): void;
  /** Milliseconds left, or 0 once settled. */
  remaining(): number;
  readonly state: "running" | "paused" | "fired" | "cancelled";
}

export function createUndoWindow(ms: number, onExpire: () => void, clock: () => number = Date.now): UndoWindow {
  let left = ms;
  let startedAt = clock();
  let timer: ReturnType<typeof setTimeout> | null = null;
  let state: UndoWindow["state"] = "running";
  const arm = () => {
    startedAt = clock();
    timer = setTimeout(() => {
      timer = null;
      if (state !== "running") return;
      state = "fired";
      left = 0;
      onExpire();
    }, left);
  };
  arm();
  return {
    pause() {
      if (state !== "running") return;
      if (timer) clearTimeout(timer);
      timer = null;
      left = Math.max(0, left - (clock() - startedAt));
      state = "paused";
    },
    resume() {
      if (state !== "paused") return;
      state = "running";
      arm();
    },
    cancel() {
      if (state === "fired" || state === "cancelled") return;
      if (timer) clearTimeout(timer);
      timer = null;
      state = "cancelled";
      left = 0;
    },
    remaining() {
      if (state === "running") return Math.max(0, left - (clock() - startedAt));
      return state === "paused" ? left : 0;
    },
    get state() {
      return state;
    },
  };
}
