# Chat delivery: what exists, what is missing, and what must be decided

Status: a PLAN and DECISION record for the owner. It is not authorization to build or apply anything. Settings 09 ships a read-only preview only: no sender, worker, scheduler, destination, webhook test, outbox enqueue, email or provider connection exists, and the Chat updates section has no Send, Save, Enable or Test control.

## What the preview needs from the database

Nothing. `GET /api/events/[eventId]/updates` checks event access, builds invented example text and answers. It reads no stored data and writes nothing. A read-only hosted metadata check (24 Nov 2026) found `outbox` and `notification_prefs` absent; the preview works without both. Installing either would not make delivery available, and no migration is part of this slice.

## Enablement matrix (future, separate task)

| Area | Exists today | Missing for real delivery | Notes and minimal dependency |
| --- | --- | --- | --- |
| Message formatting | `lib/integrations/notifier.ts` and `chat-text.ts`: sanitizing, Slack and Teams payloads, link rules | Provider rendering evidence (entity handling in Slack plain_text, Teams card rendering) | No provider has been contacted, so rendering is untested against the real services. |
| Local queue | `lib/server/outbox.ts` (enqueue, backoff rules) and the prepared migration `20261030090000_live_execution.sql` (`outbox` table, unique `dedupe_key` index) | The table is not applied on hosted; no producer enqueues; no consumer reads it | The migration also creates `run_events`. Apply only as a deliberate, reviewed step with its own rollback. A unique key prevents a duplicate local insert only. |
| Preferences | `notification_prefs` is defined in `20261103090000_p2_ops_records.sql` (the in-app notification system) | Not applied on hosted; unrelated to external chat | In-app notifications and quiet hours stay a separate system. Chat must not change their semantics. |
| Sender and worker | None | A worker that claims rows, calls a provider with a timeout, records the outcome, and never runs from a live command | Must keep the live path free of provider calls (the audit in `lib/server/outbox.test.ts`). |
| Destinations and credentials | None | Where a webhook or app credential lives, who may rotate it, which hosts are approved (`validateWebhookTarget` exists) | Never stored in this app today. Do not collect addresses or secrets until this is decided. |
| Permissions | Event viewer/editor/owner may see the example | Who may configure destinations and who may enable delivery per event | A new capability decision, not implied by viewing. |
| Audience and data policy | Pattern masking of email, phone, links, mentions | What each audience may see; what must never be sent | Masking is not a privacy guarantee: names and unusual shapes are not recognised. |
| Unknown outcomes | State explanations on the page, as examples only | A defined rule for a lost or timed-out provider reply | Provider acceptance is not read or acted on. An unknown outcome after a possible handover is not a rejection and is not safe to resend automatically. A local unique key cannot give exactly-once external delivery. |
| Acceptance and pilot | None | Evidence of retry, repeat-protection and unknown-outcome handling against a test destination; a pilot event with a named owner and a way to turn it off | Gates below. |

## Proposed gates (proposals, not settings)

1. Owner names the responsible account and the supported provider(s).
2. Audience and data policy written and reviewed.
3. Credential storage and rotation reviewed; approved hosts listed.
4. Migrations reviewed and applied to an isolated database first, with rollback.
5. Sender and worker tested against a disposable destination, including a lost reply.
6. A limited pilot with a stop condition.

None of these has started.
