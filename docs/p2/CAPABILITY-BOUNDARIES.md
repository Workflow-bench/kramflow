# What KramFlow does and does not do (KF-008)

Plain statements, each tied to something in this repository. Where a limit has not been measured, it says so.

## Offline and weak connections
- A browser that loses its connection keeps what is on screen. Edits made offline are NOT saved to the server until the connection returns; an edit with no confirmed outcome is shown as "unknown" and is never resent automatically.
- Live commands (Go, Hold, Skip) are never queued offline. A lost, hung or corrupt command stays "unknown" until the person checks.
- Printed paper cannot check itself for freshness without a connection. The freshness QR needs one.

## Connectors (direction of data)
- Calendar feed (ICS): read in or out as stated on the connection; nothing is written to a calendar unless the connection says "send".
- Webhooks in: accepted only with a valid signature from that connection's own secret.
- Control adapters (Companion, hardware): contract and test harness only. They are OFF and cannot send a live command.
- No connector reports "healthy" or "delivered" unless a real provider receipt exists. Today none is wired to a real provider.

## Roles
Owner, editor, viewer, caller, controller, observer, presenter, specialist. The preview in Settings shows exactly what each can do (`lib/domain/effective-access.ts`).

## Scale tested
Only the pure plan logic has been measured at 100 / 300 / 1000 rows (see MEASUREMENTS.md). Rendering, simultaneous editors, import, paste and print at those sizes are NOT yet measured. No performance budget has been agreed.

## Recovery limits
- Deleted cues can be restored from the trash, at the end of their show.
- Live actions on stage cannot be undone.
- Prepared database changes are not yet applied anywhere; features that need them answer "not enabled" until they are.
- Backup and restore have not been drilled (open gate).

## Device control, chat updates and signed-in devices (remaining-local pass, 2026-11-03)
- **Device control is OFF** (`CONTROL_ADAPTERS_ENABLED = false`). Settings → Device control records an *intent* (which commands, for which run and issued version, until when), a kill switch, a manual-fallback pointer, the command-stage legend and one-time pairing codes. It cannot run a cue. Without migration `20261108090000` every state answers "not installed"; an unreadable state is never shown as armed, paired or disarmed.
- **Public redeem route** `/api/control/pair/redeem`: authorized only by a six-digit one-time code (hashed, 10 minutes, single use), attempts reserved before lookup (5 tries, then 1 minute doubling to 30 minutes), 400 malformed, 404 wrong/expired/used/not-installed (indistinguishable), 429 locked out, 503 store unreadable. It issues no credential.
- **Chat updates are OFF**: no sender is connected and email is not built. The screen previews a sample message only.
- **Signed-in devices**: the sign-in service gives KramFlow no session list and no per-device revoke, so the screen says the list is unavailable and offers no revoke.
- The adapter contract is exercised against the real capability logic with a synthetic actor in `lib/integrations/control-authority.test.ts`; that is protocol evidence only, not a device or database proof.

## Device control, Settings 08 (2026-11-20): what changed and what did not
- **Still OFF.** `CONTROL_ADAPTERS_ENABLED` stays `false`. Nothing here sends a command, opens a connection or issues a credential. A redeemed pairing code answers `credentialIssued: false`.
- **Intent is fenced.** Arm now requires the show, run, issued version AND the control epoch the person reviewed (`expected`). A changed run/version is `409 stale_run`, a moved epoch is `409 stale_epoch`, an unreadable run lookup is `503 run_unreadable`; none writes anything. Arm and Disarm are single database functions (`control_arm`, `control_disarm`) that lock one per-event epoch row, so a delayed Arm prepared before a kill cannot revive the intent. The linearization point is the epoch-row lock. **R1:** the reviewed run is no longer trusted from the route's earlier read: `control_arm` (migration `20261123090000`) re-checks the active show, the running live run and its issued version under row locks in the same transaction as the write, so a run or issued-version change after the route's read is refused (`stale_run` / `no_run`, no intent, no epoch move); without the run tables it answers `run_unavailable` (503) and writes nothing. A permission withdrawn for ONE area (pairing, or intent/kill) ends that area's authority in the page: its late results, held codes and drafts are discarded and nothing is restored if the permission returns; the other area and the kill are untouched. "Disarmed" ends the recorded intent only: it cannot undo a command a future adapter had already been authorised to send.
- **Emergency disarm** needs no baseline, no commands and no matching run, takes a stable attempt id (replay-safe) and answers with the canonical result.
- **Permissions are separate and unchanged.** Intent (read, Arm, Disarm) needs event `live.control`; pairing preparation (list, make, revoke) needs event `integrations.manage` (held only by the event owner preset: the scoped-grant table does not allow an owner preset, so a controller grant never includes it). A show-scoped controller does not get the event-wide kill. Any widening is an owner decision (see the handoff).
- **Pairing preparation** has metadata (label, times, state), a version-conditional revoke, a unique live-code guard and redemption/revocation serialised under a row lock on the database clock. The public redeem route's abuse reservation FAILS OPEN when its datastore is unreadable (lib/server/rate-limit.ts); that is the existing documented behaviour and is not changed here.
- Run is `/e/{eventId}/operator`; `/run` does not exist. The Settings link uses the shared destination resolver.

