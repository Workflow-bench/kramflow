# Operating runbooks and boundaries (KF-349)

Short, for the person at the desk. Each one says what you see, what to do, and what the app will NOT do for you. Words in quotes are what the screen says. If a runbook does not settle it, call the support owner on the card (`docs/pilot/SUPPORT-AND-RECOVERY.md`). These are written from the app's behaviour in source and fixture tests; none has been run with a person yet (`docs/FALLBACK_DRILL.md` is the drill).

## 1. Hand over control

You see the control strip on Run: "You have control", "No one has control", or someone else's name with "renewed Ns ago".

1. Giver: press **Release** in the strip, or answer a request with the hand-off button. The other person then presses the take-control button.
2. Taker, nobody holds it: press take control.
3. Taker, someone else holds it and is live: **Ask for control** first and wait. **Take over** is the last resort; it is recorded.
4. If the strip says "renewal is late" the holder may be offline. If it says "no renewal for Ns. You can take control now." take it.

The app will not: let two people send commands at once, or move the show when control changes. After a hand-off, read the current cue aloud and confirm it with the other person.

## 2. Network lost or unsure

You see: a red band, "Offline: live commands are stopped on this screen", or "Uncertain: live commands are stopped on this screen", and the connection badge.

1. Stop pressing Go. The screen refuses live commands (Start, Go, Previous, Hold, Skip, Cut, Jump, End, take control, alerts) and the server refuses them too. Nothing is queued.
2. Switch to the printed Emergency pack (runbook 6). Call cues by voice using each department's own manual control.
3. When the connection returns the screen re-reads the show before it offers commands. It does **not** advance on its own.
4. Compare the screen's current cue with the paper. If they differ, choose deliberately (Jump). Enter paper times afterwards as corrections.

If one command "still has no confirmed outcome", use its **Check** button. Do not press **Send the same command again** until the check says the server does not have it.

## 3. A screen looks stale

You see on any output: the plan line ("Plan: issued version N", or "draft") and an age line. "Updated 4 s ago." is fresh. After 15 seconds it reads "Stale: last update 20 s ago." After one missed update it reads "Reconnecting. Showing what was received N s ago.", and after two, "Disconnected. Showing what was received N s ago."

1. Do not trust that screen's timer until it says Updated again.
2. Check the venue network; reload the screen. It shows a loading state, then current content after one successful update; it never shows an old page as current. The age line must say "Updated" again.
3. If the plan line says "draft", confirm with the caller before relying on a change.
4. If it stays stale, run from the caller console or the Emergency pack and tell the support owner.

Outputs never send commands. A stale output is a display problem, not a control problem.

## 4. A save failed or is unsure

You see the status at the foot of the cue form: **Saving…**, **Unsaved changes**, **Saved at 14:32**, **Not saved. Your changes are still here.**, **Not saved. Someone else changed the same thing.**, or **Not confirmed. This may or may not have saved.**

1. "Not saved": nothing was written. Fix the field it names, or reload the cue and try again. Your draft is kept.
2. "Someone else changed the same thing": choose per field (yours or theirs), then save again.
3. "Not confirmed": the request may have succeeded. Press **Check what the server shows** in the form (it only reads). Do not press Save again until it says the server does not have your change.
4. Closing a form with unsaved edits asks first.

The app will not: resend a save by itself, or call an unconfirmed save "saved".

## 5. Access was revoked or a link is dead

You see on a display: "this link is no longer valid". On the console a role change shows as read-only ("You can watch the show but not run it").

1. A display with a revoked or expired link shows nothing from the show; it takes effect on that display's next update (seconds).
2. Ask the event owner for a new link (Dashboard, Share links). Make a **backstage** link only for screens that need contacts; the owner can preview exactly what each screen of a link will show before sharing it.
3. A person who lost edit rights keeps read access; their open forms cannot save.
4. To remove a link now: owner opens the link list and revokes it.

The app will not: show a revoked link's old content, or let a link issue commands (links are read-only).

## 6. Use the Emergency pack

Where: Plan, Export menu, **Emergency pack (print)**.

1. Before the show: choose the source (current plan, or a specific issued version), print it, and write the version number on the sheet. Keep a second copy with the support owner.
2. The pack shows the plan label (draft or issued N), the event time zone, when it was generated and a fingerprint, the event's fallback instructions, who to call (the support and fallback owner), role-scoped contacts and the rundown.
3. If the fallback or support owner text says it is missing, the event owner has not filled it in. Fill it in before the show.
4. During a failure: run from the paper. Check the version number on the paper against the version the team agreed.

The pack is a snapshot. It does not update. If the plan changed after printing, reprint and replace every copy.

## Operating boundaries (what to assume)

- "Accepted" means the server took a command. It never means a device or screen did something.
- Cues do not drive hardware. There is no device automation.
- Live commands stop whenever the screen cannot confirm the show and who has control.
- Share links are read-only and show only what their screen type needs; presenter contacts appear only on the Green Room screen of a backstage link.
- Readiness and issued versions need database updates that are **not installed yet** on the live project; until they are, those features answer "not enabled" rather than pretending.
- AI drafts and reads. It sends nothing, runs nothing and changes nothing until a person saves the reviewed result.
- No performance, uptime or recovery-time promises are made; none were measured.
