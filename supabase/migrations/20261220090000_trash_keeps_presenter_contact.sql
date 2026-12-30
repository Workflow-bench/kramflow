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
--
-- And restore_program_from_trash for the restore: claim the snapshot, put the cue back (its restricted contact returns through the existing trigger) and mark the snapshot restored, in ONE transaction. The snapshot
-- row is locked (for update) first, so two simultaneous restores of one entry serialise and the second finds nothing to restore. Any failure, including one while the contact is restored, rolls everything back: the
-- snapshot stays unclaimed and recoverable, and no cue or contact is left behind. A conflict answers with a status and changes nothing.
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

create or replace function restore_program_from_trash(p_trash_id uuid, p_event_id uuid, p_user uuid)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  t program_trash%rowtype; snap jsonb; ver integer; sid text; room jsonb; wanted text; tail record; nxt integer;
  placement text := 'end_of_show'; cols text; new_id text; has_tail boolean;
begin
  -- Lock the snapshot first: a concurrent restore (or the event being deleted) waits here and then re-checks restored_at / existence.
  select * into t from program_trash where id = p_trash_id and event_id = p_event_id and restored_at is null for update;
  if not found then return jsonb_build_object('status', 'not_found'); end if;
  snap := t.snapshot;
  if coalesce(jsonb_typeof(snap -> 'version'), '') <> 'number' or coalesce(snap ->> 'version', '') !~ '^[0-9]+$' then return jsonb_build_object('status', 'invalid_snapshot'); end if; -- version 0 (never edited) is a real version
  ver := (snap ->> 'version')::integer;
  new_id := snap ->> 'id';
  sid := snap ->> 'session_id';
  if sid is not null and not exists (select 1 from sessions where id::text = sid and event_id = p_event_id) then return jsonb_build_object('status', 'session_gone'); end if;
  if snap ->> 'auditorium_id' is not null then
    select to_jsonb(a) into room from auditoriums a where a.id::text = snap ->> 'auditorium_id';
    if room is not null and room ->> 'deleted_at' is not null then return jsonb_build_object('status', 'room_deleted'); end if;
  end if;
  if exists (select 1 from programs where id::text = new_id) then return jsonb_build_object('status', 'id_in_use'); end if;
  select sort_order, partition_id into tail from programs where event_id = p_event_id and session_id::text = coalesce(sid, '') order by sort_order desc limit 1;
  has_tail := found;
  nxt := coalesce(tail.sort_order, 0) + 1;
  -- Sections are runs of neighbouring rows: the cue keeps its section only when that section is where the show now ends (or the show is empty and the section still exists); otherwise it goes unsectioned to the end.
  wanted := snap ->> 'partition_id';
  if wanted is not null then
    if has_tail then
      if tail.partition_id::text = wanted then placement := 'original_section'; end if;
    elsif exists (select 1 from partitions where id::text = wanted and event_id = p_event_id) then placement := 'original_section';
    end if;
  end if;
  snap := snap || jsonb_build_object('sort_order', nxt, 'version', ver + 1);
  if placement = 'end_of_show' then snap := snap || jsonb_build_object('partition_id', null, 'section_label', null); end if;
  -- Insert exactly the columns the snapshot carries (a column added later keeps its default). The BEFORE INSERT trigger on programs moves presenter_contact into the restricted table in this same statement.
  select string_agg(quote_ident(attname), ', ') into cols from pg_attribute
   where attrelid = 'public.programs'::regclass and attnum > 0 and not attisdropped and attgenerated = '' and snap ? attname::text;
  begin
    execute format('insert into programs (%1$s) select %1$s from jsonb_populate_record(null::programs, $1)', cols) using snap;
  exception when unique_violation then
    -- A cue with that id appeared between the check and the insert: a conflict, not a failure. The sub-transaction undid the insert and the snapshot is untouched. Any other unique violation is a real error and is re-raised.
    if exists (select 1 from programs where id::text = new_id) then return jsonb_build_object('status', 'id_in_use'); end if;
    raise;
  end;
  update program_trash set restored_at = now(), restored_by = p_user where id = p_trash_id;
  return jsonb_build_object('status', 'restored', 'program_id', new_id, 'placement', placement);
end $$;
revoke all on function restore_program_from_trash(uuid, uuid, uuid) from public, anon, authenticated;
grant execute on function restore_program_from_trash(uuid, uuid, uuid) to service_role;
commit;
