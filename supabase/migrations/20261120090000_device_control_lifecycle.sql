-- PREPARED, NOT APPLIED to hosted. Apply on isolated databases only; run supabase/tests/device_control_lifecycle.sql afterwards (rolled back).
-- Settings 08, Device control: atomic stored-intent, emergency-disarm and pairing-preparation lifecycle. EXTERNAL EXECUTION STAYS OFF (CONTROL_ADAPTERS_ENABLED = false). Nothing here sends a command, opens a connection or creates a credential.
--
-- APPLY ORDER (fresh install and already-installed alike). Needs only `events`; it does NOT need the runs/issues/planning chain:
--   1. 20261108090000_p2_control_state.sql         (control_armings, control_receipts, control_pairings; RLS on, anon/authenticated revoked)
--   2. this file
-- The run/issued-version baseline an Arm is checked against is read by the application from `runs` when that table exists; without it the page says the running show can't be read and refuses to arm.
-- Every statement is add-if-not-exists or create-or-replace, so the file can be run twice. No existing intent, receipt or pairing row is rewritten or deleted.
--
-- Serialisation. control_epochs holds ONE row per event (created on first use) whose `epoch` increases by one on every Arm and every Disarm. Arm, Disarm and replace-intent each lock that row FOR UPDATE, so they run one at a time per event.
-- An Arm names the epoch the person reviewed; if the epoch has moved (any Arm or Disarm since) it is refused as `stale` and changes nothing. LINEARIZATION POINT: the instant the function holds the epoch row lock.
-- A delayed Arm that was prepared before a kill therefore cannot revive the intent after the kill; a deliberate fresh Arm after reading the new epoch can proceed. Nothing here claims "disarmed forever", and a command a future adapter had
-- already been authorised to send cannot be undone by a disarm.
-- The reviewed show/run/issued version is checked by the application against the live run immediately before the call (a changed or missing target is refused with no write); the database fences the epoch and stores the reviewed target.
begin;

create table if not exists control_epochs (
  event_id uuid primary key references events(id) on delete cascade,
  epoch integer not null default 0 check (epoch >= 0),
  updated_at timestamptz not null default now()
);
create table if not exists control_disarms (
  event_id uuid not null references events(id) on delete cascade,
  attempt_id uuid not null,
  epoch integer not null,
  disarmed_ids uuid[] not null default '{}',
  disarmed_by uuid,
  disarmed_at timestamptz not null default now(),
  primary key (event_id, attempt_id)
);
alter table control_epochs enable row level security;
alter table control_disarms enable row level security;

alter table control_armings add column if not exists attempt_id uuid;
alter table control_armings add column if not exists epoch integer;
alter table control_armings add column if not exists show_id text;
alter table control_armings add column if not exists intent jsonb;
alter table control_armings add column if not exists disarmed_by uuid;
alter table control_armings add column if not exists disarm_reason text check (disarm_reason in ('disarm', 'replaced'));
create unique index if not exists control_armings_attempt_uidx on control_armings (event_id, attempt_id) where attempt_id is not null;
create index if not exists control_armings_active_idx on control_armings (event_id) where disarmed_at is null;

alter table control_pairings add column if not exists created_at timestamptz not null default now();
alter table control_pairings add column if not exists attempt_id uuid;
alter table control_pairings add column if not exists intent jsonb;
alter table control_pairings add column if not exists revoked_at timestamptz;
alter table control_pairings add column if not exists revoked_by uuid;
alter table control_pairings add column if not exists version integer not null default 1;
create unique index if not exists control_pairings_attempt_uidx on control_pairings (event_id, attempt_id) where attempt_id is not null;
-- A six-digit code may exist ONCE among codes that can still be redeemed, so a code can never match another event's preparation. Used and revoked rows keep their hash for history and free the slot.
create unique index if not exists control_pairings_active_code_uidx on control_pairings (code_hash) where used_at is null and revoked_at is null;

-- Request identity and the hash are write-once.
create or replace function control_rows_guard() returns trigger language plpgsql set search_path = public as $$
begin
  if tg_table_name = 'control_armings' then
    if new.attempt_id is distinct from old.attempt_id or new.intent is distinct from old.intent or new.run_id is distinct from old.run_id or new.issue_version is distinct from old.issue_version
       or new.commands is distinct from old.commands or new.expires_at is distinct from old.expires_at or new.armed_at is distinct from old.armed_at then
      raise exception 'an arming record cannot be changed, only disarmed' using errcode = '23514';
    end if;
    if old.disarmed_at is not null and new.disarmed_at is distinct from old.disarmed_at then raise exception 'a disarmed record cannot change again' using errcode = '23514'; end if;
  else
    if new.attempt_id is distinct from old.attempt_id or new.intent is distinct from old.intent or new.code_hash is distinct from old.code_hash or new.label is distinct from old.label or new.expires_at is distinct from old.expires_at then
      raise exception 'a pairing record cannot be changed, only used or revoked' using errcode = '23514';
    end if;
  end if;
  return new;
end $$;
drop trigger if exists control_armings_guard_trg on control_armings;
create trigger control_armings_guard_trg before update on control_armings for each row execute function control_rows_guard();
drop trigger if exists control_pairings_guard_trg on control_pairings;
create trigger control_pairings_guard_trg before update on control_pairings for each row execute function control_rows_guard();

create or replace function control_arming_json(a control_armings) returns jsonb language sql immutable set search_path = public as $$
  select jsonb_build_object('id', a.id, 'event_id', a.event_id, 'show_id', a.show_id, 'run_id', a.run_id, 'issue_version', a.issue_version, 'commands', to_jsonb(a.commands), 'armed_by', a.armed_by,
    'armed_at', a.armed_at, 'expires_at', a.expires_at, 'disarmed_at', a.disarmed_at, 'disarm_reason', a.disarm_reason, 'epoch', a.epoch, 'attempt_id', a.attempt_id, 'intent', a.intent)
$$;
create or replace function control_pairing_json(p control_pairings) returns jsonb language sql immutable set search_path = public as $$
  select jsonb_build_object('id', p.id, 'event_id', p.event_id, 'label', p.label, 'created_at', p.created_at, 'expires_at', p.expires_at, 'used_at', p.used_at, 'revoked_at', p.revoked_at, 'version', p.version,
    'attempt_id', p.attempt_id, 'intent', p.intent)
$$;

-- One coherent read: the epoch, the latest arming and the DATABASE clock.
create or replace function control_snapshot(p_event uuid) returns jsonb language plpgsql security definer stable set search_path = public as $$
declare e integer; a control_armings;
begin
  select epoch into e from control_epochs where event_id = p_event; e := coalesce(e, 0);
  select * into a from control_armings where event_id = p_event order by epoch desc nulls last, armed_at desc, id desc limit 1;
  return jsonb_build_object('epoch', e, 'now_ms', floor(extract(epoch from clock_timestamp()) * 1000)::bigint, 'arming', case when a.id is null then null else control_arming_json(a) end);
end $$;

create or replace function control_arm(p_event uuid, p_actor uuid, p_attempt uuid, p_show text, p_run text, p_issue_version integer, p_commands text[], p_minutes integer, p_expected_epoch integer)
returns jsonb language plpgsql security definer set search_path = public as $$
declare e control_epochs; a control_armings; cmds text[]; v_intent jsonb; replaced uuid[];
begin
  if p_attempt is null or p_event is null then return jsonb_build_object('status', 'invalid'); end if;
  if p_run is null or btrim(p_run) = '' or p_show is null or btrim(p_show) = '' then return jsonb_build_object('status', 'invalid_target'); end if;
  if p_issue_version is null or p_issue_version < 1 then return jsonb_build_object('status', 'invalid_target'); end if;
  if p_commands is null or cardinality(p_commands) < 1 or cardinality(p_commands) > 4 or array_position(p_commands, null) is not null then return jsonb_build_object('status', 'invalid_commands'); end if;
  select coalesce(array_agg(c order by c), '{}') into cmds from (select distinct unnest(p_commands) c) s;
  if cardinality(cmds) <> cardinality(p_commands) or not (cmds <@ array['next','hold','resume','start']) then return jsonb_build_object('status', 'invalid_commands'); end if;
  if p_minutes is null or p_minutes < 1 or p_minutes > 120 then return jsonb_build_object('status', 'invalid_minutes'); end if;
  if p_expected_epoch is null or p_expected_epoch < 0 then return jsonb_build_object('status', 'invalid'); end if;
  v_intent := jsonb_build_object('kind', 'arm', 'show', p_show, 'run', p_run, 'issueVersion', p_issue_version, 'commands', to_jsonb(cmds), 'minutes', p_minutes, 'expectedEpoch', p_expected_epoch);
  insert into control_epochs (event_id) values (p_event) on conflict do nothing;
  select * into e from control_epochs where event_id = p_event for update;   -- linearization point
  select * into a from control_armings where event_id = p_event and attempt_id = p_attempt;
  if found then
    if a.intent is not null and a.intent = v_intent then return jsonb_build_object('status', 'replay', 'arming', control_arming_json(a), 'epoch', e.epoch); end if;
    return jsonb_build_object('status', 'conflict');
  end if;
  if e.epoch <> p_expected_epoch then return jsonb_build_object('status', 'stale', 'epoch', e.epoch); end if;
  with r as (update control_armings set disarmed_at = now(), disarmed_by = p_actor, disarm_reason = 'replaced' where event_id = p_event and disarmed_at is null and expires_at > now() returning id)
    select coalesce(array_agg(id), '{}') into replaced from r;
  update control_epochs set epoch = epoch + 1, updated_at = now() where event_id = p_event returning * into e;
  insert into control_armings (id, event_id, run_id, issue_version, commands, armed_by, armed_at, expires_at, attempt_id, epoch, show_id, intent)
    values (gen_random_uuid(), p_event, p_run, p_issue_version, cmds, p_actor, now(), now() + make_interval(mins => p_minutes), p_attempt, e.epoch, p_show, v_intent) returning * into a;
  return jsonb_build_object('status', 'ok', 'arming', control_arming_json(a), 'epoch', e.epoch, 'replaced', to_jsonb(replaced));
end $$;

-- Emergency disarm. Needs NO baseline, NO chosen commands and NO matching run. Same attempt = same answer.
create or replace function control_disarm(p_event uuid, p_actor uuid, p_attempt uuid)
returns jsonb language plpgsql security definer set search_path = public as $$
declare e control_epochs; d control_disarms; ids uuid[];
begin
  if p_attempt is null or p_event is null then return jsonb_build_object('status', 'invalid'); end if;
  insert into control_epochs (event_id) values (p_event) on conflict do nothing;
  select * into e from control_epochs where event_id = p_event for update;   -- linearization point
  select * into d from control_disarms where event_id = p_event and attempt_id = p_attempt;
  if found then return jsonb_build_object('status', 'replay', 'epoch', d.epoch, 'disarmed', to_jsonb(d.disarmed_ids), 'attempt_id', d.attempt_id); end if;
  with r as (update control_armings set disarmed_at = now(), disarmed_by = p_actor, disarm_reason = 'disarm' where event_id = p_event and disarmed_at is null and expires_at > now() returning id)
    select coalesce(array_agg(id), '{}') into ids from r;
  update control_epochs set epoch = epoch + 1, updated_at = now() where event_id = p_event returning * into e;
  insert into control_disarms (event_id, attempt_id, epoch, disarmed_ids, disarmed_by) values (p_event, p_attempt, e.epoch, ids, p_actor);
  return jsonb_build_object('status', 'ok', 'epoch', e.epoch, 'disarmed', to_jsonb(ids), 'attempt_id', p_attempt);
end $$;

create or replace function control_pair_create(p_event uuid, p_actor uuid, p_attempt uuid, p_label text, p_code_hash text, p_minutes integer)
returns jsonb language plpgsql security definer set search_path = public as $$
declare lab text := btrim(coalesce(p_label, '')); p control_pairings; v_intent jsonb; n integer;
begin
  if p_attempt is null or p_event is null or p_code_hash is null or length(p_code_hash) <> 64 then return jsonb_build_object('status', 'invalid'); end if;
  if char_length(lab) < 1 or char_length(lab) > 60 or lab ~ '[[:cntrl:]]' then return jsonb_build_object('status', 'invalid_label'); end if;
  if p_minutes is null or p_minutes < 1 or p_minutes > 60 then return jsonb_build_object('status', 'invalid'); end if;
  v_intent := jsonb_build_object('kind', 'pair', 'label', lab, 'minutes', p_minutes);
  perform pg_advisory_xact_lock(hashtextextended('control_pairings:' || p_event::text, 0));
  select * into p from control_pairings where event_id = p_event and attempt_id = p_attempt;
  if found then
    if p.intent is not null and p.intent = v_intent then return jsonb_build_object('status', 'replay', 'pairing', control_pairing_json(p)); end if;
    return jsonb_build_object('status', 'conflict');
  end if;
  select count(*) into n from control_pairings where event_id = p_event and used_at is null and revoked_at is null and expires_at > now();
  if n >= 10 then return jsonb_build_object('status', 'limit'); end if;
  -- An expired, never-used code with the same hash gives up its slot (revoked as 'expired' history stays); a live one is a collision the caller answers with a NEW candidate code.
  update control_pairings set revoked_at = now(), version = version + 1 where code_hash = p_code_hash and used_at is null and revoked_at is null and expires_at <= now();
  if exists (select 1 from control_pairings where code_hash = p_code_hash and used_at is null and revoked_at is null) then return jsonb_build_object('status', 'code_collision'); end if;
  begin
    insert into control_pairings (id, event_id, code_hash, label, created_by, expires_at, attempt_id, intent) values (gen_random_uuid(), p_event, p_code_hash, lab, p_actor, now() + make_interval(mins => p_minutes), p_attempt, v_intent) returning * into p;
  exception when unique_violation then
    -- Another event drew the same live code at the same instant (the per-event lock does not cover other events): this is a collision, answered with a NEW candidate, never a failure and never a shared code.
    return jsonb_build_object('status', 'code_collision');
  end;
  return jsonb_build_object('status', 'ok', 'pairing', control_pairing_json(p));
end $$;

create or replace function control_pair_revoke(p_event uuid, p_id uuid, p_version integer, p_actor uuid)
returns jsonb language plpgsql security definer set search_path = public as $$
declare p control_pairings;
begin
  select * into p from control_pairings where id = p_id and event_id = p_event for update;
  if not found then return jsonb_build_object('status', 'not_found'); end if;
  if p.used_at is not null then return jsonb_build_object('status', 'used', 'pairing', control_pairing_json(p)); end if;
  if p.revoked_at is not null then return jsonb_build_object('status', 'already_revoked', 'pairing', control_pairing_json(p)); end if;
  if p.expires_at <= now() then return jsonb_build_object('status', 'expired', 'pairing', control_pairing_json(p)); end if;
  if p.version <> p_version then return jsonb_build_object('status', 'stale', 'pairing', control_pairing_json(p)); end if;
  update control_pairings set revoked_at = now(), revoked_by = p_actor, version = version + 1 where id = p.id returning * into p;
  return jsonb_build_object('status', 'ok', 'pairing', control_pairing_json(p));
end $$;

-- Redeem on the DATABASE clock, under the row lock: redemption and revocation of one code serialise, and only one of them can win. No credential is issued here.
create or replace function control_pair_redeem(p_hash text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare p control_pairings;
begin
  if p_hash is null or length(p_hash) <> 64 then return jsonb_build_object('status', 'invalid'); end if;
  select * into p from control_pairings where code_hash = p_hash and used_at is null and revoked_at is null and expires_at > now() for update;
  if not found then return jsonb_build_object('status', 'invalid'); end if;
  update control_pairings set used_at = now(), version = version + 1 where id = p.id returning * into p;
  return jsonb_build_object('status', 'ok', 'id', p.id, 'event_id', p.event_id, 'label', p.label);
end $$;

revoke all on table control_epochs, control_disarms from public, anon, authenticated;
revoke all on table control_armings, control_receipts, control_pairings from public, anon, authenticated;
grant select, insert, update, delete on table control_epochs, control_disarms, control_armings, control_receipts, control_pairings to service_role;
revoke all on function control_rows_guard() from public, anon, authenticated;
revoke all on function control_arming_json(control_armings) from public, anon, authenticated;
revoke all on function control_pairing_json(control_pairings) from public, anon, authenticated;
revoke all on function control_snapshot(uuid) from public, anon, authenticated;
revoke all on function control_arm(uuid, uuid, uuid, text, text, integer, text[], integer, integer) from public, anon, authenticated;
revoke all on function control_disarm(uuid, uuid, uuid) from public, anon, authenticated;
revoke all on function control_pair_create(uuid, uuid, uuid, text, text, integer) from public, anon, authenticated;
revoke all on function control_pair_revoke(uuid, uuid, integer, uuid) from public, anon, authenticated;
revoke all on function control_pair_redeem(text) from public, anon, authenticated;
grant execute on function control_arming_json(control_armings), control_pairing_json(control_pairings), control_snapshot(uuid), control_arm(uuid, uuid, uuid, text, text, integer, text[], integer, integer), control_disarm(uuid, uuid, uuid),
  control_pair_create(uuid, uuid, uuid, text, text, integer), control_pair_revoke(uuid, uuid, integer, uuid), control_pair_redeem(text) to service_role;

commit;
