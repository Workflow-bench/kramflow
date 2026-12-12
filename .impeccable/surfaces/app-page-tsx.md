---
version: 1
slug: "app-page-tsx"
primary_target: "app/page.tsx"
related_targets: []
---

# Landing page (app/page.tsx) — Persuade surface

Scope: public marketing homepage, unauthenticated visitors. Not the app shell.

Audience/job: event coordinators, AV operators, stage managers currently running a live
multi-session event off a shared spreadsheet + shouting-across-the-room coordination.
Job: recognize this replaces that workflow, believe it's real and works live, sign up free.

Proof/content: the actual product mechanism (queue → four synced displays), Kramflow's
real feature set (Cue Sheet, Four Displays, Live Sync, Hold & Alerts), three real audience
personas. No fabricated logos, testimonials, or usage stats — product has no customers yet.

Constraints: must not contradict DESIGN.md's standing dark-mode-only brand commitment
without explicit user sign-off (a light marketing page linking into a dark app is a real
regression, not just an aesthetic swap). No fabricated commercial claims.

## Direction contract

THESIS: The landing page proves Kramflow is a real, working operations console, not a
diagram of one — refusing both the category default of an abstract "reasoning layer" pitch
and a purely decorative dashboard flex with no operational specificity.

OWN-WORLD: Kramflow's own established dark Liquid Glass system (warm graphite
`#0c0b09`/`#17140f`, real macOS status colors, `.glass-panel`/`.glass-chrome` materials,
Inter + JetBrains Mono tabular numerals, continuous macOS-scale radii) carries two
reference products' structural techniques, not their palettes: Oravia's technical grid
ground, animated SVG signal-flow diagrams, scroll-driven vertical lifecycle timeline with
a filling progress line, and asymmetric bento feature grid; Dreelio/OnePro's proof
strategy — a literal, faithful recreation of the real product UI as the hero's centerpiece
— and its alternating mockup-plus-copy feature-block pattern.

STORY: A visitor who has run a show off a shared spreadsheet sees the actual
queue-and-display mechanism working, believes it replaces that workflow, and signs up free.

FIRST VIEWPORT: Nav (`.glass-chrome`) → status badge → headline ("Run the show from one
screen. Sync it to every display.") → subhead naming the three real audiences → CTA row
with trust microcopy → below the fold, a large `.glass-panel` recreation of the real Cue
Sheet/Live Details UI (actual queue row anatomy, real status colors, tabular countdown) as
the literal proof surface, not an abstraction.

FORM: Brief-pinned by two user-supplied reference files (Oravia decision-traceability
landing page; Dreelio/OnePro freelancer SaaS landing page) plus an explicit three-persona
(product designer / content writer / UI-UX designer) collaborative synthesis. Concept-seed
tournament skipped per new-work.md: "a user- or brief-pinned direction beats the roll."
Build path: code-led (no image-generation-backed comp round available/proportionate here);
ambition carried in this FIRST VIEWPORT block and the named signature interaction
(scroll-driven lifecycle timeline + animated live-sync diagram), audited in behavior by the
finish reviewer.

FINISH: unreviewed and undocumented is unfinished; this build ends with the finish review,
the verdict, DESIGN.md, and every shipping raster carrying its provenance.

## Resolved decisions

- Dark Liquid Glass, confirmed by user (2026-09-09): marketing surface matches the app's
  standing brand commitment, not a break from it.
- Hero proof strategy, confirmed by user: all three — literal Cue Sheet/Console
  recreation in the hero, the animated signal-flow diagram as an accent beneath it, and
  a second literal-UI recreation (the four-tile screen picker) in its own alternating
  feature block (DisplayShowcase).

FINISH: unreviewed and undocumented is unfinished — `impeccable detect` ran clean
(no findings), `tsc --noEmit` and `npm run lint` are clean, desktop and mobile verified
live in-browser section by section including the alternating scroll-driven timeline (a
mobile-only overflow bug found and fixed: full-height rows didn't fit five-deep inside
the desktop's sticky h-screen scroll-scrub box, so mobile now gets its own plain
fade-in-on-scroll list instead of the alternating scroll-scrub layout). No new design
tokens were introduced — DESIGN.md is unchanged.
