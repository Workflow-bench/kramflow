# Fallback drill: running a show when the network fails (KF-254)

**Status: PREPARED, NOT PERFORMED.** This is the procedure and the record sheet. It has not been run with a person, a rehearsal show or a real
network failure, so nothing here is evidence that the fallback works. The requirement is met only when a named operator completes the drill
below on an isolated show, and the filled-in record is kept. A runbook is not a drill.

## Why this exists

The app stops sending live commands when it cannot confirm the show (see `lib/degraded-policy.ts`). It never queues a Go for later.
So when the network is down the show is run from paper and from the specialists' own manual controls. The drill proves a person can do that.

## Before the drill (do on an ISOLATED show, never a live one)

1. Create or pick a rehearsal show with at least 10 cues, two departments (for example Audio and Lights) and one break.
2. Issue a version of the plan. Print the **Emergency pack** (Plan page, Import / export menu, "Emergency pack (print)"). Note the version number on it.
3. Agree who is the operator (the caller), who is the observer (times and writes what happens), and the specialists' manual controls to use.
4. Start a **rehearsal run** (not a live run). Confirm no real display or device is connected.

## The drill

| Step | What the operator does | What must be true |
|---|---|---|
| 1 | Run the show from the app up to cue 3 | Go works normally |
| 2 | Observer disconnects the network (airplane mode or unplug) | The banner says live commands are STOPPED on this screen; the last cue stays on screen |
| 3 | Operator presses Go once | It is refused with a reason; nothing is sent; nothing is saved for later |
| 4 | Operator switches to the printed Emergency pack | The version number on the paper matches the version noted before |
| 5 | Run cues 4 to 7 from paper, calling departments by voice, using each specialist's manual control | The observer writes the real time of each Go on the record sheet |
| 6 | Restore the network | The screen catches up and re-reads the show before offering commands again; it does NOT advance by itself |
| 7 | Operator compares the screen's position with the paper position | Any difference is noted; the operator resolves it deliberately (Jump) |
| 8 | Observer enters the paper times as corrections (Run record, Correct time) | Corrections are new records; the originals stay |

## Pass criteria

- No command was applied twice and none was applied without a person pressing it.
- The operator could name the cue they were on at every point, from paper, with no help from the app.
- The paper pack matched the issued version.
- After reconnect the screen did not move the show on its own.
- Total time from network loss to the first paper-called cue: ______ seconds (record it; do not guess).

## Record sheet (copy this, fill it in, keep it with the show)

```
Drill date / place:
Operator / observer:
Show, issued version on the paper pack:
Network failure method:
Time network lost / first paper-called cue / network restored:
Cues run from paper:
Differences found after reconnect:
Anything the app showed that was misleading:
Anything the paper pack was missing:
Result (PASS / FAIL / PARTIAL) and why:
Signed off by:
```
