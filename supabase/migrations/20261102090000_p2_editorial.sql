-- PREPARED, NOT APPLIED. Do not apply to shared or hosted data; run supabase/tests/p2_editorial.sql on an isolated database first.
-- P2 full pass, editorial foundation (inventory KF-063, 064, 066, 072, 122, 023, 026):
--
--   program_locks         bounded row locks: owner, reason, expiry. A lock is a request routes honour (423); it is not a database lock.
--   program_trash         a deleted cue's snapshot so it can be restored later (editorial restore, never a reversal of a live action).
--   object_history        APPEND-ONLY attributed history per object: who, what, when, why, including restores and rejected changes.
--   user_view_defaults    a person's account-level view defaults (the "account default" layer under this browser's own choices).
--   account_defaults      an account owner's defaults for new events and the settings an event may override (labels, form fields, time format).
--   programs.published_number  a frozen, explicit cue number distinct from the editable sequence position.
--   events.metadata       optional event metadata (client reference, labels, branding, location detail) after essential setup.
--
-- Additive: no table or column is dropped, renamed or retyped. Depends on 20261029090000_planning_foundation.sql (has_event_access, has_event_edit_access).
begin;

create table if not exists program_locks (
  program_id uuid primary key,                 -- no FK on purpose: a lock must never block deleting the cue by cascade or cause a failure there
  event_id uuid not null references events(id) on delete cascade,
  owner_user_id uuid not null,
  owner_name text not null check (length(owner_name) between 1 and 120),
  reason text not null check (length(reason) between 3 and 160),
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  check (expires_at > created_at)               -- the 12-hour bound is enforced per acquisition by ops_acquire_lock (a renewal keeps created_at, which is the fencing identity)
);
create index if not exists program_locks_event_idx on program_locks(event_id, expires_at);
alter table program_locks enable row level security;
drop policy if exists "members read program_locks" on program_locks;
create policy "members read program_locks" on program_locks for select to authenticated using (has_event_access(event_id));
revoke all on program_locks from anon;
revoke insert, update, delete on program_locks from authenticated;

create table if not exists program_trash (
  id uuid primary key,
  event_id uuid not null references events(id) on delete cascade,
  program_id uuid not null,
  session_id text,
  snapshot jsonb not null,
  deleted_by uuid,
  deleted_by_name text,
  deleted_at timestamptz not null default now(),
  restored_at timestamptz,
  restored_by uuid
);
create index if not exists program_trash_event_idx on program_trash(event_id, deleted_at desc) where restored_at is null;
alter table program_trash enable row level security;
drop policy if exists "editors read program_trash" on program_trash;
create policy "editors read program_trash" on program_trash for select to authenticated using (has_event_edit_access(event_id));
revoke all on program_trash from anon;
revoke insert, update, delete on program_trash from authenticated;

create table if not exists object_history (
  id uuid primary key,
  event_id uuid not null references events(id) on delete cascade,
  object_kind text not null check (object_kind in ('cue', 'section', 'show', 'requirement', 'assignment', 'issue', 'proposal', 'task', 'record')),
  object_id text not null,
  action text not null check (length(action) between 1 and 60),
  actor_user_id uuid,
  actor_name text not null check (length(actor_name) <= 120),
  reason text check (length(reason) <= 500),
  summary text not null check (length(summary) <= 500),
  before jsonb,
  after jsonb,
  at timestamptz not null default now()
);
create index if not exists object_history_object_idx on object_history(event_id, object_kind, object_id, at desc);
alter table object_history enable row level security;
drop policy if exists "members read object_history" on object_history;
create policy "members read object_history" on object_history for select to authenticated using (has_event_access(event_id));
revoke all on object_history from anon;
revoke insert, update, delete on object_history from authenticated;
create or replace function object_history_append_only() returns trigger language plpgsql as $$
begin
  raise exception 'object_history is append-only' using errcode = 'restrict_violation';
end;
$$;
drop trigger if exists object_history_no_update on object_history;
create trigger object_history_no_update before update on object_history for each row execute function object_history_append_only();
drop trigger if exists object_history_no_delete on object_history;
create trigger object_history_no_delete before delete on object_history for each row
  when (pg_trigger_depth() = 0) execute function object_history_append_only();

create table if not exists user_view_defaults (
  user_id uuid primary key,
  plan_view jsonb not null default '{}'::jsonb,
  version integer not null default 1,
  updated_at timestamptz not null default now()
);
alter table user_view_defaults enable row level security;
drop policy if exists "own view defaults" on user_view_defaults;
create policy "own view defaults" on user_view_defaults for select to authenticated using (user_id = auth.uid());
revoke all on user_view_defaults from anon;
revoke insert, update, delete on user_view_defaults from authenticated;

create table if not exists account_defaults (
  owner_user_id uuid primary key,
  defaults jsonb not null default '{}'::jsonb,
  version integer not null default 1,
  updated_at timestamptz not null default now()
);
alter table account_defaults enable row level security;
drop policy if exists "own account defaults" on account_defaults;
create policy "own account defaults" on account_defaults for select to authenticated using (owner_user_id = auth.uid());
revoke all on account_defaults from anon;
revoke insert, update, delete on account_defaults from authenticated;

alter table programs add column if not exists published_number text check (published_number is null or length(published_number) between 1 and 20);
create index if not exists programs_published_number_idx on programs(session_id, published_number) where published_number is not null;
alter table events add column if not exists metadata jsonb not null default '{}'::jsonb;

-- R1 F3: atomic lock acquisition and fenced release. Serialised on the PROGRAM's key inside one transaction, so of any number of simultaneous callers exactly one is told
-- `acquired`; a release deletes only the lock that was inspected (same holder AND same created_at, the fencing identity). Service role only. The application refuses (and
-- never falls back to an ordinary upsert) when these functions are not installed.
create or replace function ops_acquire_lock(p_event_id uuid, p_program_id uuid, p_user uuid, p_user_name text, p_reason text, p_now timestamptz, p_expires timestamptz, p_max integer)
returns jsonb language plpgsql security definer set search_path = public as $$
declare cur program_locks%rowtype; mine integer; res program_locks%rowtype;
begin
  if p_expires <= p_now or p_expires > p_now + interval '12 hours' then raise exception 'lock duration out of bounds'; end if;
  perform pg_advisory_xact_lock(hashtextextended('program_lock:' || p_program_id::text, 0));
  perform pg_advisory_xact_lock(hashtextextended('program_lock_owner:' || p_event_id::text || ':' || p_user::text, 0));
  select * into cur from program_locks where program_id = p_program_id and event_id = p_event_id for update;
  if found and cur.expires_at > p_now and cur.owner_user_id <> p_user then
    return jsonb_build_object('status', 'held', 'lock', to_jsonb(cur));
  end if;
  if not found or cur.expires_at <= p_now then
    select count(*) into mine from program_locks where event_id = p_event_id and owner_user_id = p_user and expires_at > p_now and program_id <> p_program_id;
    if mine >= p_max then return jsonb_build_object('status', 'too_many'); end if;
  end if;
  insert into program_locks (program_id, event_id, owner_user_id, owner_name, reason, created_at, expires_at)
    values (p_program_id, p_event_id, p_user, p_user_name, p_reason, p_now, p_expires)
  on conflict (program_id) do update set
    owner_user_id = excluded.owner_user_id, owner_name = excluded.owner_name, reason = excluded.reason, expires_at = excluded.expires_at,
    created_at = case when program_locks.owner_user_id = excluded.owner_user_id and program_locks.expires_at > p_now then program_locks.created_at else excluded.created_at end
  returning * into res;
  return jsonb_build_object('status', 'acquired', 'lock', to_jsonb(res));
end $$;
create or replace function ops_release_lock(p_event_id uuid, p_program_id uuid, p_owner uuid, p_created_at timestamptz)
returns jsonb language plpgsql security definer set search_path = public as $$
declare cur program_locks%rowtype;
begin
  perform pg_advisory_xact_lock(hashtextextended('program_lock:' || p_program_id::text, 0));
  delete from program_locks where program_id = p_program_id and event_id = p_event_id and owner_user_id = p_owner and created_at = p_created_at;
  if found then return jsonb_build_object('status', 'released'); end if;
  select * into cur from program_locks where program_id = p_program_id and event_id = p_event_id;
  if found then return jsonb_build_object('status', 'changed', 'lock', to_jsonb(cur)); end if;
  return jsonb_build_object('status', 'changed', 'lock', null);
end $$;
revoke all on function ops_acquire_lock(uuid, uuid, uuid, text, text, timestamptz, timestamptz, integer) from public, anon, authenticated;
revoke all on function ops_release_lock(uuid, uuid, uuid, timestamptz) from public, anon, authenticated;
grant execute on function ops_acquire_lock(uuid, uuid, uuid, text, text, timestamptz, timestamptz, integer) to service_role;
grant execute on function ops_release_lock(uuid, uuid, uuid, timestamptz) to service_role;

commit;
