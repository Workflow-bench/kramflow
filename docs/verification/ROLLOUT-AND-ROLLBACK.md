# Protecting existing data during rollout (KF-263)

**Status: prepared and statically checked. Nothing has been applied to any database.** Seven migrations from `20261026090000_plan_issues.sql` to `20261101090000_show_readiness.sql` are prepared and UNAPPLIED.

## What is checked locally (K1)

`supabase/rollout-safety.test.ts` scans the seven files: no `drop table/column/schema`, no `truncate`, no rename or retype, every `create table`/`add column` guarded with `if not exists`, every function `create or replace`, one transaction each, no NOT NULL column added without a default, and the only existing-row data change is the presenter-contact move, whose copy happens before the original is cleared. It proves the shape of the files, not how Postgres behaves.

## How the app protects a running event

| Mechanism | Where |
|---|---|
| New features answer 501/503 until their table/function exists, and old paths keep working | readiness commands and export (501), cue notes (503 `cue_fence_unavailable`), backstage share links (501) |
| Tokens and existing display routes keep working | share-link token routes read-only; projection only narrows what a link sees |
| IDs are retained | no migration changes a primary key |
| AI is optional | no key means 503 and the buttons hide |

## Preflight on a COPY of production data (manual, before any apply)

```sql
-- the contact move truncates to 200 characters: find any that would be cut
select count(*) from programs where length(btrim(presenter_contact)) > 200;
-- rows the backfill will move
select count(*) from programs where presenter_contact is not null and btrim(presenter_contact) <> '';
-- existing share links (all become audience 'public')
select count(*) from share_links;
```

If the first count is above zero, decide what to do with those contacts first; the backfill would keep only the first 200 characters and then clear the original column.

## Order, flags and rollback boundary

1. Apply to a disposable copy; run `supabase/tests/*.sql` (UNRUN so far). Record results here.
2. Apply `plan_issues`, `cue_import_merge_and_mappings`, `live_command_receipts`, `planning_foundation`, `live_execution`, `cue_note_fence`, `show_readiness` in that order, each in its own transaction.
3. After each, load a real event as owner and check the Plan, an export and the Run screen.
4. Rollback boundary: **before** `planning_foundation` the app reads the contact column; after it, contacts live in `program_contacts` and the column is empty, so the old code path would show no contacts. Treat `planning_foundation` as the point of no cheap return: take a backup first (`BACKUP-RESTORE-DRILL.md`) and do not apply during a live event.
5. Feature switches are the database objects themselves: a missing table/function keeps the feature off. There is no separate flag service.

Result record: **not applied; not rehearsed.**
