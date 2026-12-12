-- ============================================================================
-- Live execution record, rehearsal notes and the durable outbox.
-- Inventory KF-140/141/142/143/149/257 (P1 batch 2).
--
-- PREPARED, NOT APPLIED. Do not apply to a shared or hosted database without separate authorization. Until it is applied
-- every route that reads or writes these tables answers "not enabled" (lib/server/db-errors.ts) and the live show runs
-- exactly as before: recording the execution log is best effort BY DESIGN (a cue must never fail to go because a history
-- row could not be written), so a database without these tables simply has no log.
--
--   1. run_events   append-only execution log: one row per fact, per run, with occurrence ids and corrections that POINT
--                   at the row they correct. UPDATE and DELETE are rejected by trigger (also for the service role).
--   2. outbox       durable asynchronous delivery for slow services (email, ERP, rentals): live acceptance writes at most
--                   one row here and never waits on a send.
--  Additive. Requires 20261029090000_planning_foundation.sql (the runs table).
-- ============================================================================
begin;

-- ---------------------------------------------------------------------------
-- 1. run_events
-- ---------------------------------------------------------------------------
create table if not exists run_events (
  id uuid primary key default gen_random_uuid(),
  event_id uuid not null references events(id) on delete cascade,
  run_id uuid references runs(id) on delete cascade,           -- null when runs are not recorded for this show
  seq bigint generated always as identity,                      -- total order within the table; never reused
  occurred_at timestamptz not null default now(),               -- SERVER time, not the device's
  kind text not null check (kind in ('command','arrival','departure','skip','cut','jump','standby','response','observed','correction','note')),
  action text,
  occurrence_id uuid,                                           -- one performance of one cue in one run
  program_id uuid,
  cue_name text,
  actor_user_id uuid,
  actor_name text,
  client_id text,
  command_id uuid,
  correlation_id uuid,
  prior_state jsonb,
  result_state jsonb,
  issue_id uuid,
  issue_version integer,
  reason text check (reason is null or length(reason) <= 500),
  department text check (department is null or length(department) <= 80),
  note text check (note is null or length(note) <= 1000),
  corrects_event_id uuid references run_events(id) on delete cascade,
  detail jsonb
);
create index if not exists run_events_run_idx on run_events(event_id, run_id, seq);
create index if not exists run_events_occurrence_idx on run_events(occurrence_id) where occurrence_id is not null;
create index if not exists run_events_program_idx on run_events(event_id, program_id, seq);
-- A command id is recorded once per kind of fact, so a retried delivery cannot log the same command twice.
create unique index if not exists run_events_command_once_idx on run_events(event_id, command_id, kind, coalesce(program_id, '00000000-0000-0000-0000-000000000000'::uuid)) where command_id is not null;

-- Append-only: an UPDATE is always refused. A DELETE is refused while its event still exists; deleting the whole EVENT removes
-- its log with it (the foreign key cascade runs after the event row is gone), so the owner can still delete an event.
create or replace function run_events_append_only()
returns trigger
language plpgsql
as $$
begin
  if tg_op = 'DELETE' and not exists (select 1 from events where id = old.event_id) then
    return old;
  end if;
  raise exception 'run_events is append-only' using errcode = 'restrict_violation';
end;
$$;
drop trigger if exists run_events_no_update on run_events;
create trigger run_events_no_update before update on run_events for each row execute function run_events_append_only();
drop trigger if exists run_events_no_delete on run_events;
create trigger run_events_no_delete before delete on run_events for each row execute function run_events_append_only();

alter table run_events enable row level security;
drop policy if exists "event members read run_events" on run_events;
create policy "event members read run_events" on run_events for select to authenticated using (has_event_access(event_id));
revoke all on run_events from anon;
revoke insert, update, delete on run_events from authenticated;   -- written by the service role only (lib/server/run-log.ts)

-- ---------------------------------------------------------------------------
-- 2. outbox
-- ---------------------------------------------------------------------------
create table if not exists outbox (
  id uuid primary key default gen_random_uuid(),
  event_id uuid references events(id) on delete cascade,
  kind text not null check (length(kind) <= 60),                -- e.g. 'email', 'erp-update', 'rental-reservation'
  payload jsonb not null,
  dedupe_key text check (dedupe_key is null or length(dedupe_key) <= 200),
  status text not null default 'pending' check (status in ('pending','sending','sent','failed','dead')),
  attempts integer not null default 0 check (attempts >= 0),
  next_attempt_at timestamptz not null default now(),
  last_error text check (last_error is null or length(last_error) <= 500),
  created_at timestamptz not null default now(),
  sent_at timestamptz
);
create unique index if not exists outbox_dedupe_idx on outbox(dedupe_key) where dedupe_key is not null;
create index if not exists outbox_due_idx on outbox(next_attempt_at) where status in ('pending','failed');
alter table outbox enable row level security;
revoke all on outbox from anon, authenticated;                  -- the service role only; nothing in the browser reads it

commit;
