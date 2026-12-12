# External API (read-only state)

**What works:** an approved external tool can READ one event's stored show state with a revocable, event-scoped key.
**What does not:** live control. No key can start, hold, resume or advance the show. The four action routes stay unconditionally gated (`403 coming_soon` for a legacy control key, `401` for any other key). This is not a Companion or Stream Deck control integration, and a lease lifecycle for external controllers does not exist.

## Deliberate contract changes (Settings 07)

- `POST /api/events/{eventId}/integrations` no longer answers `403 coming_soon` for every body. It creates a **`state:read` credential only**. A caller-supplied `live:control` or unknown scope is `400 scope_not_allowed` here and is refused again by the database. The control gate is unchanged.
- `GET /api/v1/events/{eventId}/state` now returns an explicit, versioned allowlist (`apiVersion: 1`). The old shape (`state.liveState` with every `live_state` column, `currentProgram`/`nextProgram`, `controller.active`) is **removed on purpose**: it leaked operator notes, controller client ids and any future column, queried columns that do not exist (empty `ok:true`), and called an old claim active forever.
- Revoke (`DELETE`) now needs `{ "version": n }`. Rotate needs `{ "attemptId", "version" }`. Both are conditional on the version the owner confirmed.
- New credentials default to `scopes = {state:read}` in the database. Existing credentials keep their scopes and do not expire.

## Replay contract (R1)

Every create and rotate stores an immutable canonical request identity (`intent`) with the row: `{kind:"create",label,expiresInDays}` or `{kind:"rotate",from,version}`. A repeat of the same `attemptId` replays only when the stored intent is exactly equal (the label is the trimmed label as sent, so a later rename does not change it); anything else is `409 attempt_conflict` and changes nothing, including a different lifetime, a different label, or a rotate at a different confirmed version. A replay never returns a secret and never installs the retry's digest. A row made before `intent` existed (isolated databases only) cannot be proven and answers `attempt_conflict`. Credential objects carry `event_id`, `attempt_id` and `intent` so a client can bind an acknowledgement to the event and request it proves; the lifetime is confirmed as exactly N days between the database-written `created_at` and `expires_at` (explicit no-expiry = `null`). Rotation keeps the original `expires_at` exactly, `null` included.

## Authentication

`Authorization: Bearer <key>` only. Keys in a URL, cookie or other header are never read. Missing, malformed, wrong-event, wrong-scope, revoked and expired keys are all `401`. Expiry is judged on the database clock. Only a SHA-256 digest is stored; the key is shown once and cannot be retrieved. Private responses carry `Cache-Control: no-store`.

## `GET /api/v1/events/{eventId}/state` (scope `state:read`)

Read-only: it changes no live state, lease, cue, display, receipt or broadcast.

| Field | Meaning |
| --- | --- |
| `apiVersion`, `eventId` | contract version, this event |
| `observedAt` | server time of the read |
| `stateVersion`, `stateUpdatedAt` | the stored live-state version and its last change |
| `liveStatus` | `idle` (no session, or a session not started), `running`, `held`, or `unknown` (stored position unusable) |
| `hold` | `{ active, since }` timer hold from the stored pause time |
| `activeSession` | `{ id, dayLabel, sessionLabel }` or `null` |
| `position` | `{ status: none/at_cue/unknown, order, startedAt }` for the active session only |
| `currentCue`, `nextCue` | `{ id, order, name, kind: item/break, planStatus, durationSeconds }`. Stored lengths are minutes; this contract is seconds |
| `nextCueStatus` | `found`, `none_following`, `unknown` (not decidable), `not_applicable` |
| `controller` | `{ occupied: true/false/"unknown", staleAfterSeconds }` on the server clock, by the same 45 s staleness as the live controls. No holder or device identity |
| `basis` | `{ source, changedDuringRead, note }` |

The current cue is the stored position (an absent exact row is `unknown`, never the first row). The next cue is the next row in order whose plan status is not `cut`. Not exposed: operator notes, contacts, presenter state, alerts, raw controller ids, item actuals, other sessions' progress, future columns.
Errors: `404 live_state_missing`; `503 state_unavailable` with `part` (`live_state`, `session`, `cues`): a failed child read is never an empty success; `401`; `429`; `503 auth_unavailable`.
A `200` shows the stored state at `observedAt`. It does not show that any device or display is connected or in step.

## Limits

Per credential: `EXTERNAL_API_RATE_LIMIT_PER_MINUTE` (default 120). Per caller address and event, rejected requests: `EXTERNAL_API_FAILURE_LIMIT_PER_MINUTE` (default 30). Answer `429` with `Retry-After`; successes carry `RateLimit-Limit` and `RateLimit-Remaining`. Counters live in one server instance's memory, so this is backpressure, not a distributed quota or a capacity promise. The dashboard login lockout is not reused.

## Management (owner only, re-checked against event ownership)

`GET` list (metadata only), `POST` create `{attemptId, label, expiresInDays: 30|90|180|365|null}`, `PATCH /{id}` rename `{version,label}`, `DELETE /{id}` revoke `{version}`, `POST /{id}/rotate`. A repeated `attemptId` is a replay: it adds nothing and can never return the secret again. Last use records the last authorized request (key accepted), at most once a minute, best effort.

Do not put a key in a button URL, share link or bookmark.
