# Positioning, segment and pilot plan (KF-001 to KF-004)

**Status: DRAFT for the owner. Nothing here is decided, measured or sent.** Decisions are listed in `OWNER-DECISIONS.md`. No outreach message has been written for sending or sent.

## KF-001 Position: the plan-to-show execution bridge

One sentence for the pilot: **KramFlow connects the issued plan, what the show needs and who confirmed it, who is allowed to call it, the live run, and what actually happened.**

| Link in the chain | In the product now | Honest limit |
|---|---|---|
| Plan | Cue sheet, import (XLSX, CSV, paste, AI-assisted with review), export with provenance | Inline cell editing and a detail inspector are not built (KF-048) |
| Issue | Immutable issued versions, amendment approval, acknowledgement | Database objects are prepared and unapplied |
| Readiness | Requirements, assignments, named confirmations, flags, exceptions, My call, Backstage | Same: statements answer 501 until the database function is installed |
| Caller authority | Control claim, release, request, take over; viewers read-only | No real-device proof |
| Live run | Go, Previous, Hold, Skip, Cut, End with reasons and receipts | Receipts need the unapplied migration; "accepted" never means a device acted |
| Outputs | Displays and share links project only what each screen needs; version and freshness line | No real-display proof |
| Actual results | Run record, corrections as new records, timing report | No pilot data yet |

## KF-002 Initial segment (hypothesis, to validate)

The owner's stated target is **studio and auditorium productions**, reached by **public sign-up plus direct pilot outreach**. Treat it as a hypothesis: choose it only after interviews and observed pilot work, not on this plan alone.

Interview guide for the owner to use (not a message):

1. Walk me through your last show from first plan to the end. Who touched the run of show?
2. What changed after the plan was "final"? How did each person find out?
3. What did you print or keep on paper during the show?
4. When has someone acted on an old version? What happened?
5. Who decides to switch to the fallback, and how do they know it is time?
6. Which tools do you use for the plan today, and what would make you unable to switch?
7. Who else is in the room and what do they need to see?

Record answers per person and role. The segment decision is made from patterns across at least several interviews and one observed event.

## KF-003 Prove the complete event loop

One controlled pilot event, with a named fallback owner (`SUPPORT-AND-RECOVERY.md`), run under `docs/runbooks/OPERATING-RUNBOOKS.md`:

| Stage | What must be shown | Local evidence today | Needs the real pilot |
|---|---|---|---|
| Plan | Team builds or imports the real run of show | Import and plan tests (K3/K4) | Real file, real team |
| Issue | Version issued, acknowledged | K3 | Real people |
| Prepare | Needs recorded, owners confirm | K3/K4 (fixtures) | K5: apply migrations on an isolated copy first |
| Rehearse | Rehearsal run, nothing reaches live outputs | K4 | Real rehearsal |
| Amend | A change after issue is approved and re-acknowledged | K3/K4 | Real amendment |
| Hand off | Control passes between two people | K4 (scripted) | Two real devices |
| Run | Show is called with the app, fallback ready | - | Real show |
| Close | Run record and corrections reviewed | K3 | Real data |

This is not proof until the pilot happens. Local checks only show the pieces behave as designed.

## KF-004 Success before the pilot

Measures, with how each is captured. **Targets are left blank on purpose**; they are agreed with pilot users. No ROI or uptime figure is promised.

| Measure | Definition | How captured | Baseline | Target |
|---|---|---|---|---|
| Setup time | From first sign-in to an issued plan for the pilot event | Observer's stopwatch; plan/issue timestamps | **Not recorded** | set with pilot users |
| Missed changes | Changes after issue that a person acted on late or not at all | Acknowledgement records plus observer notes | **Not recorded** | set with pilot users |
| Readiness discovery | Time from a need becoming a problem to the owner knowing | Flag time versus owner's first view; observer | **Not recorded** | set with pilot users |
| Error recovery | Time from a failed action or lost connection to a correct state | Observer; unresolved-command records | **Not recorded** | set with pilot users |
| Support effort | Minutes of help requested per event, by kind | Support log kept by the support owner | **Not recorded** | set with pilot users |

Baseline method: before the pilot, ask the team to run their current process for one event or a rehearsal and have an observer time the same five things. Record them in this table.
