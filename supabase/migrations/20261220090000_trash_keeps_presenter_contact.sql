-- KF-05. PREPARED for the isolated CI stack only. Do not apply to a shared or hosted database without the owner's approval.
--
-- Deleting a cue erases its presenter contact: the contact lives in the restricted program_contacts table and a trigger removes the row with the cue. ops_delete_cues (group delete) snapshotted
-- to_jsonb(row), in which presenter_contact has been null since the contact moved to the restricted table, so a restored cue came back without its contact.
--
-- This replaces ops_delete_cues so each snapshot also carries the contact, read from the restricted table inside the same transaction and function (security definer, service role only), before the
-- cue is deleted. program_trash is readable by editors only, the same audience as program_contacts. On restore the snapshot is inserted into programs and the existing trigger stores the contact
-- again. Behaviour is otherwise identical to 20261107090000_p2_group_cues.sql. 
--
-- It also adds delete_program_to_trash for the single-cue delete: the contact read, the snapshot and delete_program run in ONE transaction, so a failure at any step rolls back the others (no snapshot
-- without a delete, no delete without a snapshot, no contact lost). Same audience rules: security definer, service role only; program_trash and program_contacts keep their own editor-read policies.
begin;
create or replace function ops_delete_cues(p_event_id uuid, p_user uuid, p_user_name text, p_versions jsonb)
returns jsonb language plpgsql security definer set search_path = public as $$
declare r record; deleted text[] := '{}'; live record; srcs text[]; contact text;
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
    select presenter_contact into contact from program_contacts where program_id = r.id and event_id = p_event_id;
    insert into program_trash (id, event_id, program_id, session_id, snapshot, deleted_by, deleted_by_name)
    values (gen_random_uuid(), p_event_id, r.id, r.session_id,
            case when contact is not null and btrim(contact) <> '' then to_jsonb(r) || jsonb_build_object('presenter_contact', contact) else to_jsonb(r) end,
            p_user, left(p_user_name, 120));
    delete from programs where id = r.id;
    deleted := deleted || r.id::text;
  end loop;
  return jsonb_build_object('status', 'ok', 'deleted', to_jsonb(deleted));
end $$;
revoke all on function ops_delete_cues(uuid, uuid, text, jsonb) from public, anon, authenticated;
grant execute on function ops_delete_cues(uuid, uuid, text, jsonb) to service_role;

create or replace function delete_program_to_trash(p_id uuid, p_event_id uuid, p_user uuid, p_user_name text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare r programs%rowtype; contact text;
begin
  select * into r from programs where id = p_id and event_id = p_event_id for update;
  if not found then return jsonb_build_object('status', 'not_found'); end if;
  select presenter_contact into contact from program_contacts where program_id = r.id and event_id = p_event_id;
  insert into program_trash (id, event_id, program_id, session_id, snapshot, deleted_by, deleted_by_name)
  values (gen_random_uuid(), p_event_id, r.id, r.session_id,
          case when contact is not null and btrim(contact) <> '' then to_jsonb(r) || jsonb_build_object('presenter_contact', contact) else to_jsonb(r) end,
          p_user, left(p_user_name, 120));
  perform delete_program(p_id, p_event_id);
  return jsonb_build_object('status', 'ok');
end $$;
revoke all on function delete_program_to_trash(uuid, uuid, uuid, text) from public, anon, authenticated;
grant execute on function delete_program_to_trash(uuid, uuid, uuid, text) to service_role;
commit;
