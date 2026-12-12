-- PREPARED, NOT APPLIED. Do not apply to shared or hosted data; run supabase/tests/p2_group_cues.sql on an isolated database first.
-- P2 remaining-local pass (KF-060, 061): move or delete a GROUP of cues, optionally with their section, as one transaction. Additive: two functions, nothing altered or dropped.
-- Depends on 20261102090000_p2_editorial.sql (program_locks, program_trash). The application refuses (never loops single updates) when these are not installed.
begin;
create or replace function ops_move_cues(p_event_id uuid, p_user uuid, p_versions jsonb, p_target_session text, p_target_partition uuid, p_section uuid)
returns jsonb language plpgsql security definer set search_path = public as $$
declare r record; n integer; next_order integer; moved text[] := '{}'; live record; srcs text[];
begin
  if jsonb_typeof(p_versions) <> 'object' or (select count(*) from jsonb_object_keys(p_versions)) not between 1 and 50 then return jsonb_build_object('status', 'refused', 'reason', 'Choose 1 to 50 cues.'); end if;
  perform pg_advisory_xact_lock(hashtextextended('group:' || p_event_id::text || ':' || p_target_session, 0));
  if not exists (select 1 from sessions where id = p_target_session and event_id = p_event_id) then return jsonb_build_object('status', 'refused', 'reason', 'That show is not part of this event.'); end if;
  select count(*) into n from programs where event_id = p_event_id and id::text in (select jsonb_object_keys(p_versions));
  if n <> (select count(*) from jsonb_object_keys(p_versions)) then return jsonb_build_object('status', 'refused', 'reason', 'One of those cues is not part of this event.'); end if;
  for r in select id, version, session_id from programs where event_id = p_event_id and id::text in (select jsonb_object_keys(p_versions)) order by id for update loop
    if r.version <> (p_versions ->> r.id::text)::integer then return jsonb_build_object('status', 'conflict', 'id', r.id::text); end if;
    srcs := srcs || r.session_id::text;
    if exists (select 1 from program_locks where program_id::text = r.id::text and event_id = p_event_id and expires_at > now() and owner_user_id <> p_user) then return jsonb_build_object('status', 'refused', 'reason', 'One of those cues is locked by someone else.'); end if;
  end loop;
  select active_session_id into live from live_state where event_id = p_event_id;
  if live.active_session_id is not null and (live.active_session_id::text = p_target_session or live.active_session_id::text = any (srcs)) then return jsonb_build_object('status', 'refused', 'reason', 'A show involved is live. Moving cues needs it to be off air.'); end if;
  if p_section is not null then
    if not exists (select 1 from partitions where id = p_section and event_id = p_event_id) then return jsonb_build_object('status', 'refused', 'reason', 'That section is not part of this event.'); end if;
    if exists (select 1 from programs where event_id = p_event_id and partition_id = p_section and not (id::text in (select jsonb_object_keys(p_versions)))) then return jsonb_build_object('status', 'refused', 'reason', 'The section has cues that are not in the group.'); end if;
    update partitions set session_id = p_target_session where id = p_section and event_id = p_event_id;
  elsif p_target_partition is not null and not exists (select 1 from partitions where id = p_target_partition and event_id = p_event_id and session_id = p_target_session) then
    return jsonb_build_object('status', 'refused', 'reason', 'That section is not in the show you chose.');
  end if;
  select coalesce(max(sort_order), 0) into next_order from programs where session_id = p_target_session;
  for r in select id from programs where event_id = p_event_id and id::text in (select jsonb_object_keys(p_versions)) order by session_id, sort_order loop
    next_order := next_order + 1;
    update programs set session_id = p_target_session, partition_id = coalesce(p_section, p_target_partition), sort_order = next_order, version = version + 1, updated_at = now() where id = r.id;
    moved := moved || r.id::text;
  end loop;
  return jsonb_build_object('status', 'ok', 'moved', to_jsonb(moved));
end $$;

create or replace function ops_delete_cues(p_event_id uuid, p_user uuid, p_user_name text, p_versions jsonb)
returns jsonb language plpgsql security definer set search_path = public as $$
declare r record; deleted text[] := '{}'; live record; srcs text[];
begin
  if jsonb_typeof(p_versions) <> 'object' or (select count(*) from jsonb_object_keys(p_versions)) not between 1 and 50 then return jsonb_build_object('status', 'refused', 'reason', 'Choose 1 to 50 cues.'); end if;
  if (select count(*) from programs where event_id = p_event_id and id::text in (select jsonb_object_keys(p_versions))) <> (select count(*) from jsonb_object_keys(p_versions)) then return jsonb_build_object('status', 'refused', 'reason', 'One of those cues is not part of this event.'); end if;
  for r in select * from programs where event_id = p_event_id and id::text in (select jsonb_object_keys(p_versions)) order by id for update loop
    if r.version <> (p_versions ->> r.id::text)::integer then return jsonb_build_object('status', 'conflict', 'id', r.id::text); end if;
    srcs := srcs || r.session_id::text;
    if exists (select 1 from program_locks where program_id::text = r.id::text and event_id = p_event_id and expires_at > now() and owner_user_id <> p_user) then return jsonb_build_object('status', 'refused', 'reason', 'One of those cues is locked by someone else.'); end if;
  end loop;
  select active_session_id into live from live_state where event_id = p_event_id;
  if live.active_session_id is not null and live.active_session_id::text = any (srcs) then return jsonb_build_object('status', 'refused', 'reason', 'A show involved is live. Deleting cues needs it to be off air.'); end if;
  for r in select * from programs where event_id = p_event_id and id::text in (select jsonb_object_keys(p_versions)) order by id loop
    insert into program_trash (id, event_id, program_id, session_id, snapshot, deleted_by, deleted_by_name) values (gen_random_uuid(), p_event_id, r.id, r.session_id, to_jsonb(r), p_user, left(p_user_name, 120));
    delete from programs where id = r.id;
    deleted := deleted || r.id::text;
  end loop;
  return jsonb_build_object('status', 'ok', 'deleted', to_jsonb(deleted));
end $$;
revoke all on function ops_move_cues(uuid, uuid, jsonb, text, uuid, uuid) from public, anon, authenticated;
revoke all on function ops_delete_cues(uuid, uuid, text, jsonb) from public, anon, authenticated;
grant execute on function ops_move_cues(uuid, uuid, jsonb, text, uuid, uuid) to service_role;
grant execute on function ops_delete_cues(uuid, uuid, text, jsonb) to service_role;
commit;
