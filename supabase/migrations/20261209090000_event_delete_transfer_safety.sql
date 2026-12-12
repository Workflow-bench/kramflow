-- ============================================================================
-- Settings 12 (Danger Zone): owner-bound event deletion and ownership transfer.
--
-- PREPARED, NOT APPLIED to hosted. Apply BEFORE the application code that calls it: without these functions the app
-- answers "not enabled" and deletes or transfers nothing. Additive and idempotent. No row is rewritten or removed.
--
-- Contract
--   * Both mutations lock the event row first and re-check the CURRENT owner, the reviewed baseline and the typed name
--     inside the same transaction as the write. A check made earlier by the application is only a courtesy.
--   * Deletion is refused while the event is live, a run is open, or device control is armed. Nothing is finished,
--     disarmed, broadcast or sent anywhere to make deletion possible.
--   * live_state is required: if it cannot be read the call fails. runs and control_armings are optional features: when
--     the table does not exist the state it records cannot exist, and the preview says the check does not apply.
--   * No foreign key, trigger or policy is changed: the existing cascade from events already removes the dependent rows
--     (proved on an isolated database, including runs, whose show reference is ON DELETE RESTRICT).
--   * No replay receipts. A second request for a deleted event answers not_found, never "deleted".
--   * Callable by the service role only.
--
-- Lock order: events row first (delete: FOR UPDATE; transfer: FOR NO KEY UPDATE, which does not block the foreign-key
-- checks of ordinary child inserts), then live_state / runs (delete) or the one membership row (transfer). A lock that
-- cannot be had within 5 s, or a deadlock, aborts the whole transaction: nothing is changed.
-- ============================================================================
begin;

-- What stands in the way of deleting this event now. Read-only; the caller holds whatever locks it needs.
create or replace function event_delete_blockers(p_event_id uuid) returns text[]
language plpgsql stable security definer set search_path = public as $$
declare
  out text[] := '{}';
  active text;
  progress jsonb;
  ord numeric;
  items integer;
  found_one boolean;
begin
  select active_session_id, progress_by_session into active, progress from live_state where event_id = p_event_id;
  if active is not null and jsonb_typeof(progress -> active -> 'currentOrder') = 'number' then
    ord := (progress -> active ->> 'currentOrder')::numeric;
    select count(*) into items from programs where session_id = active;
    if ord <= items then out := out || 'show_live'::text; end if;
  end if;
  if to_regclass('public.runs') is not null then
    execute 'select exists (select 1 from runs where event_id = $1 and state = ''running'' and kind = ''live'')' into found_one using p_event_id;
    if found_one then out := out || 'live_run'::text; end if;
    execute 'select exists (select 1 from runs where event_id = $1 and state = ''running'' and kind = ''rehearsal'')' into found_one using p_event_id;
    if found_one then out := out || 'rehearsal_run'::text; end if;
  end if;
  if to_regclass('public.control_armings') is not null then
    execute 'select exists (select 1 from control_armings where event_id = $1 and disarmed_at is null and expires_at > clock_timestamp())' into found_one using p_event_id;
    if found_one then out := out || 'device_armed'::text; end if;
  end if;
  return out;
end $$;

-- The values a deletion confirmation was made from. Name, date, venue and owner; not a whole-event version.
create or replace function event_delete_baseline(e events) returns text
language sql immutable set search_path = public as $$
  select md5(jsonb_build_array(e.id, e.owner_id, e.name, e.event_date, e.venue)::text);
$$;

create or replace function event_delete_preview(p_event_id uuid, p_actor uuid) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  e events%rowtype;
  r record;
  n bigint;
  impact jsonb := '{}'::jsonb;
begin
  select * into e from events where id = p_event_id;
  if not found then return jsonb_build_object('status', 'not_found'); end if;
  if e.owner_id is distinct from p_actor then return jsonb_build_object('status', 'not_owner'); end if;
  -- Every table in THIS database whose rows are removed with the event, found from the foreign keys themselves.
  for r in
    select c.conrelid::regclass::text as tbl, a.attname as col
      from pg_constraint c
      join pg_class t on t.oid = c.conrelid
      join pg_namespace ns on ns.oid = t.relnamespace
      join pg_attribute a on a.attrelid = c.conrelid and a.attnum = c.conkey[1]
     where c.contype = 'f' and c.confrelid = 'public.events'::regclass and c.confdeltype = 'c'
       and ns.nspname = 'public' and array_length(c.conkey, 1) = 1
     order by 1
  loop
    execute format('select count(*) from %s where %I = $1', r.tbl, r.col) into n using p_event_id;
    impact := impact || jsonb_build_object(replace(r.tbl, 'public.', ''), n);
  end loop;
  return jsonb_build_object(
    'status', 'ok', 'event_id', e.id, 'name', e.name, 'event_date', e.event_date, 'venue', e.venue,
    'baseline', event_delete_baseline(e), 'impact', impact, 'blockers', to_jsonb(event_delete_blockers(p_event_id)),
    'checks', jsonb_build_object('runs', to_regclass('public.runs') is not null, 'device_control', to_regclass('public.control_armings') is not null));
end $$;

create or replace function delete_event_checked(p_event_id uuid, p_actor uuid, p_name text, p_baseline text) returns jsonb
language plpgsql security definer set search_path = public set lock_timeout = '5s' as $$
declare
  e events%rowtype;
  blockers text[];
  n integer;
begin
  select * into e from events where id = p_event_id for update;
  if not found then return jsonb_build_object('status', 'not_found'); end if;
  if e.owner_id is distinct from p_actor then return jsonb_build_object('status', 'not_owner'); end if;
  if p_name is null or p_name is distinct from e.name then return jsonb_build_object('status', 'name_mismatch'); end if;
  if p_baseline is null or p_baseline is distinct from event_delete_baseline(e) then return jsonb_build_object('status', 'changed'); end if;
  -- Freeze the operational state: a live command already writing waits here, a later one finds no event.
  perform 1 from live_state where event_id = p_event_id for update;
  if to_regclass('public.runs') is not null then execute 'select 1 from runs where event_id = $1 for update' using p_event_id; end if;
  if to_regclass('public.control_armings') is not null then execute 'select 1 from control_armings where event_id = $1 for update' using p_event_id; end if;
  blockers := event_delete_blockers(p_event_id);
  if array_length(blockers, 1) is not null then return jsonb_build_object('status', 'unsafe', 'blockers', to_jsonb(blockers)); end if;
  delete from events where id = p_event_id and owner_id = p_actor;
  get diagnostics n = row_count;
  if n <> 1 then raise exception 'event delete matched % rows', n; end if;
  return jsonb_build_object('status', 'deleted', 'event_id', p_event_id);
end $$;

-- Eligible new owners: accepted members of THIS event with a real account that has an email, never the owner.
create or replace function event_transfer_baseline(m event_collaborators, p_email text) returns text
language sql immutable set search_path = public as $$
  select md5(jsonb_build_array(m.id, m.event_id, m.user_id, m.role, m.status, p_email)::text);
$$;

create or replace function event_transfer_preview(p_event_id uuid, p_actor uuid) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare e events%rowtype; members jsonb; own_email text;
begin
  select * into e from events where id = p_event_id;
  if not found then return jsonb_build_object('status', 'not_found'); end if;
  if e.owner_id is distinct from p_actor then return jsonb_build_object('status', 'not_owner'); end if;
  select nullif(btrim(email), '') into own_email from auth.users where id = p_actor;
  select coalesce(jsonb_agg(x order by x ->> 'email'), '[]'::jsonb) into members from (
    select jsonb_build_object('user_id', m.user_id, 'email', u.email,
             'name', nullif(btrim(coalesce(u.raw_user_meta_data ->> 'full_name', u.raw_user_meta_data ->> 'name', '')), ''),
             'role', m.role, 'baseline', event_transfer_baseline(m, u.email)) as x
      from event_collaborators m join auth.users u on u.id = m.user_id
     where m.event_id = p_event_id and m.status = 'accepted' and m.user_id <> e.owner_id and nullif(btrim(u.email), '') is not null
     order by u.email limit 200
  ) q;
  return jsonb_build_object('status', 'ok', 'event_id', e.id, 'name', e.name, 'owner_id', e.owner_id, 'owner_email_available', own_email is not null, 'members', members);
end $$;

create or replace function transfer_event_owner_checked(p_event_id uuid, p_from uuid, p_to uuid, p_name text, p_target_baseline text, p_actor_name text) returns jsonb
language plpgsql security definer set search_path = public set lock_timeout = '5s' as $$
declare
  e events%rowtype;
  m event_collaborators%rowtype;
  from_email text;
  to_email text;
  to_label text;
  n integer;
begin
  select * into e from events where id = p_event_id for no key update;
  if not found then return jsonb_build_object('status', 'not_found'); end if;
  if e.owner_id is distinct from p_from then return jsonb_build_object('status', 'not_owner'); end if;
  if p_to is null or p_to = p_from then return jsonb_build_object('status', 'same'); end if;
  if p_name is null or p_name is distinct from e.name then return jsonb_build_object('status', 'name_mismatch'); end if;
  -- The membership row is locked: removal and role changes wait for this transaction, or this one waits for them and then sees the result.
  select * into m from event_collaborators where event_id = p_event_id and user_id = p_to and status = 'accepted' for update;
  if not found then return jsonb_build_object('status', 'target_not_member'); end if;
  select nullif(btrim(email), ''), nullif(btrim(coalesce(raw_user_meta_data ->> 'full_name', raw_user_meta_data ->> 'name', '')), '') into to_email, to_label from auth.users where id = p_to;
  if to_email is null then return jsonb_build_object('status', 'target_not_member'); end if;
  if p_target_baseline is null or p_target_baseline is distinct from event_transfer_baseline(m, (select email from auth.users where id = p_to)) then return jsonb_build_object('status', 'changed'); end if;
  -- invited_email is NOT NULL: without the old owner's email nothing is written. No placeholder.
  select nullif(btrim(email), '') into from_email from auth.users where id = p_from;
  if from_email is null then return jsonb_build_object('status', 'owner_email_unavailable'); end if;
  update events set owner_id = p_to where id = p_event_id and owner_id = p_from;
  get diagnostics n = row_count;
  if n <> 1 then raise exception 'ownership update matched % rows', n; end if;
  delete from event_collaborators where event_id = p_event_id and user_id = p_to;
  insert into event_collaborators (event_id, user_id, role, status, accepted_at, invited_email)
    values (p_event_id, p_from, 'editor', 'accepted', now(), from_email)
    on conflict (event_id, user_id) do update set role = 'editor', status = 'accepted';
  insert into activity_log (event_id, action, detail, actor_user_id, actor_name)
    values (p_event_id, 'ownerTransfer', left('Transferred ownership to ' || coalesce(to_label, 'another member'), 500), p_from, left(coalesce(p_actor_name, 'Owner'), 200));
  return jsonb_build_object('status', 'transferred', 'event_id', p_event_id, 'owner_id', p_to);
end $$;

-- Service role only. The browser's roles can neither call these nor (no policy grants it) write events directly.
revoke all on function event_delete_blockers(uuid) from public, anon, authenticated;
revoke all on function event_delete_baseline(events) from public, anon, authenticated;
revoke all on function event_delete_preview(uuid, uuid) from public, anon, authenticated;
revoke all on function delete_event_checked(uuid, uuid, text, text) from public, anon, authenticated;
revoke all on function event_transfer_baseline(event_collaborators, text) from public, anon, authenticated;
revoke all on function event_transfer_preview(uuid, uuid) from public, anon, authenticated;
revoke all on function transfer_event_owner_checked(uuid, uuid, uuid, text, text, text) from public, anon, authenticated;
grant execute on function event_delete_blockers(uuid) to service_role;
grant execute on function event_delete_baseline(events) to service_role;
grant execute on function event_delete_preview(uuid, uuid) to service_role;
grant execute on function delete_event_checked(uuid, uuid, text, text) to service_role;
grant execute on function event_transfer_baseline(event_collaborators, text) to service_role;
grant execute on function event_transfer_preview(uuid, uuid) to service_role;
grant execute on function transfer_event_owner_checked(uuid, uuid, uuid, text, text, text) to service_role;

-- The earlier transfer function has no baseline or name check. The application no longer calls it; close it to callers.
do $$
begin
  if to_regprocedure('public.transfer_event_owner(uuid, uuid, uuid)') is not null then
    revoke execute on function public.transfer_event_owner(uuid, uuid, uuid) from service_role;
  end if;
end $$;

commit;
