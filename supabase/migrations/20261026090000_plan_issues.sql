-- ============================================================================
-- plan_issues — immutable issued versions of an event's plan.
-- Inventory KF-114 (publish immutable issued versions) and KF-116 (amendment
-- diffs read from two stored snapshots).
--
-- PREPARED, NOT APPLIED. Reviewable only. Applying a migration to a hosted
-- project needs separate explicit authorization. Until it is applied the API
-- routes under app/api/events/[eventId]/issues answer 501 ("not enabled on
-- this database yet") instead of failing obscurely.
--
-- Design:
--  * One row per issue: a full, self-contained snapshot of the RESOLVED plan
--    (lib/plan/snapshot.ts) plus its content hash. Nothing else (readiness,
--    acknowledgements, live position) lives here; those are separate state
--    dimensions.
--  * Immutable: an UPDATE trigger rejects every change, unconditionally. There
--    is no delete route and no delete policy; rows disappear only when the
--    whole event is deleted (ON DELETE CASCADE), which is the event owner's
--    deliberate act.
--  * Attribution survives account deletion WITHOUT any update. The issuer is
--    stored as an opaque user id with NO foreign key (issued_by_user_id) plus
--    the display name at the time (issued_by_name). A foreign key with
--    ON DELETE SET NULL would have to UPDATE the row when the issuer's account
--    is deleted, which the immutability trigger (correctly) rejects, so it
--    could block deleting an issuer who is still referenced. Trade-off: the
--    retained user id is a pseudonymous identifier after the account is gone;
--    it is not joined to anything and is dropped with the event.
--  * Idempotent issuing: the client picks attempt_id before sending, unique per
--    event, so a retry after a lost response returns the version already
--    created instead of making another (lib/server/plan-issues.ts).
--  * Numbered per event (version_number) with a uniqueness constraint, so two
--    simultaneous issues cannot take the same number; the API retries.
--  * Readable by event members through RLS (has_event_access), the same
--    pattern as the other event-scoped tables. Writes go through the API with
--    the service role after requireEventAccess(..., "editor"). Snapshots never
--    contain presenter contact details.
--  * Additive; no existing table or function is altered.
-- ============================================================================

begin;

create table if not exists plan_issues (
  id uuid primary key default gen_random_uuid(),
  event_id uuid not null references events(id) on delete cascade,
  version_number integer not null check (version_number > 0),
  label text,
  note text,
  snapshot_schema integer not null default 1,
  snapshot jsonb not null,
  content_hash text not null check (content_hash ~ '^[0-9a-f]{64}$'),
  cue_count integer not null default 0,
  issued_by_user_id uuid not null,
  issued_by_name text,
  attempt_id uuid,
  issued_at timestamptz not null default now(),
  unique (event_id, version_number)
);

create index if not exists plan_issues_event_issued_idx on plan_issues(event_id, version_number desc);
create unique index if not exists plan_issues_event_attempt_idx on plan_issues(event_id, attempt_id) where attempt_id is not null;

create or replace function plan_issues_reject_update()
returns trigger
language plpgsql
as $$
begin
  raise exception 'plan_issues rows are immutable (issue %)', old.id using errcode = 'restrict_violation';
end;
$$;

drop trigger if exists plan_issues_immutable on plan_issues;
create trigger plan_issues_immutable
  before update on plan_issues
  for each row execute function plan_issues_reject_update();

alter table plan_issues enable row level security;

drop policy if exists "event members read plan_issues" on plan_issues;
create policy "event members read plan_issues" on plan_issues
  for select to authenticated using (has_event_access(event_id));

commit;
