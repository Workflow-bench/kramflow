// Product vocabulary (inventory KF-019). One word per thing, in what people READ. Code and the database keep their own
// names (a "partition" is stored as a partitions row); this file says what the screen calls it, and a test fails if a
// banned word reaches user-facing text.

export const TERMS = {
  event: { label: "Event", means: "The whole gathering: dates, venue, team. Holds one or more shows." },
  show: { label: "Show", means: "One performance or programme with its own plan, e.g. the Friday evening session. Stored as a session." },
  section: { label: "Section", means: "A named block of cues inside a show (Opening, Interval). It can have its own start time and shows a count and total length. Stored as a partition." },
  cue: { label: "Cue", means: "One line of the plan: a person on stage, a break, a video. Stored as a program." },
  run: { label: "Run", means: "One go at performing a show, live or rehearsal. A run records which issued version it followed." },
  issue: { label: "Issue", means: "A numbered, frozen copy of the plan that people are told to follow." },
} as const;

/** Words that must not appear in user-facing text, with what to say instead. */
export const BANNED_TERMS: ReadonlyArray<{ word: RegExp; use: string }> = [
  { word: /\bpartitions?\b/i, use: "section" },
  { word: /\bprograms?\b(?! of| for)/i, use: "cue" },
];

export type TermKey = keyof typeof TERMS;
