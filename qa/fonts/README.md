# Fonts for mounted tests

The app loads Inter through `next/font` (`app/layout.tsx`), which sets `--font-inter`. The mounted harness bundles components
without Next, so `--font-inter` is undefined there and the page falls back to the platform's system stack: San Francisco on a
Mac, usually Liberation Sans (Arial's metrics) on the Linux CI runner. Text widths differ between those faces, so a layout can
pass on one machine and overflow on another.

`QA_FONT` picks the face for a mounted run (see `font-setup.ts`):

| `QA_FONT` | Face | Use |
|---|---|---|
| unset | platform system stack | fallback coverage, the default run |
| `inter` | the app's own face | what users see, run as a second CI step |
| `arial` | Arial (or its metric twin) | reproduces the Linux fallback on a Mac |

`inter-latin.woff2` is the Latin subset that `next build` downloads from Google Fonts for this app. Inter is copyright The Inter
Project Authors (https://github.com/rsms/inter) and licensed under the SIL Open Font License 1.1 (https://openfontlicense.org).
