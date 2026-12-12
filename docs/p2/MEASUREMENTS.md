# Size and fanout measurements (KF-265, KF-266)

Run: `npx vitest run lib/perf --reporter=verbose`.

Recorded in this pass (pure functions only, median of 7, Node v24.18.0, darwin/arm64, one machine):

| Rows | Filter | Blast radius | Diagnostics (200 events) |
|---|---|---|---|
| 100 | 0.06 ms | 0.01 ms | 0.03 ms |
| 300 | 0.05 ms | 0.01 ms | 0.02 ms |
| 1000 | 0.18 ms | 0.05 ms | 0.02 ms |

## Real Plan page in Chromium (KF-265, KF-266, KF-068)

Run: `R2_MEASURE_OUT=<file> PLAYWRIGHT_BROWSERS_PATH=<dir> npx vitest run qa/p2-r2/plan-size.mounted.test.ts`. The real Plan page rendered over an in-memory fixture backend (no server, no network), one show with N cues, 1200x750, Chrome for Testing 153.0.8010.36 (Playwright 1.64.1 expects 156: mismatch, unresolved), Node v24.18.0, darwin/arm64, one machine, one run. Raw numbers: `remaining-local/evidence/measurements/plan-render.json`.

| Cues | Page ready | Cue numbers readable on the page | DOM nodes | Scroll frame gap p50 / p95 | JS heap | Horizontal overflow |
|---|---|---|---|---|---|---|
| 100 | 0.28 s | 100 | 3,789 | 17 / 17 ms | 23 MB | 0 px |
| 300 | 0.42 s | 300 | 11,212 | 17 / 17 ms | 42 MB | 0 px |
| 1000 | 1.05 s | 1000 | 37,173 | 17 / 18 ms | 92 MB | 0 px |

Reading: the page renders every row (about 37 DOM nodes per cue); load grows roughly linearly; scrolling holds the 60 Hz frame gap on this machine at all three sizes. **Virtualization is not added**: nothing measured shows a problem at 1000 cues here, and any change must keep the focused row, search and print behaviour. This is NOT a capacity claim for a venue laptop, a tablet or a long-running session.

Defect found by the measurement and fixed (KF-068): the tooltip kept its long unbroken text laid out while invisible and widened the page; it is now hidden when not shown, width-capped and wrapped (`components/ui/tooltip.tsx`).

The import parse measurement is in `lib/perf/measure.test.ts`.

## Still not measured (need a real server, real devices, or people)
Typing-to-paint time in a cue field at 1000 rows (the fixture has no search box and the field edit was not instrumented), simultaneous editors and viewers, realtime fanout, a real server round trip for the Plan read, spreadsheet import of a very large file in the browser, a tablet or phone processor, an eight-hour session. No budget is claimed.
