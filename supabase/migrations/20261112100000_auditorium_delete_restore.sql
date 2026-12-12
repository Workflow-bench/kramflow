-- ============================================================================
-- Settings 03 (Auditoriums): a recoverable Delete / Restore with a usage check the database enforces.
--
--   * auditoriums.deleted_at (null = active). A deleted room keeps its id, its event and its name; nothing is purged in this slice. A room is never removed by this file.
--   * delete_auditorium():  ONE transaction: lock the room row (FOR UPDATE), check the version the person was looking at, count every cue that still references it and refuse
--     ('in_use') when there is any, otherwise stamp deleted_at and bump the version. Cue requirements and live data are never touched.
--   * restore_auditorium(): lock, check the version, honest about a name now used by an ACTIVE room of the same event ('name_in_use' unless the caller says to keep both), clear
--     deleted_at, keep the same id.
--   * programs trigger: any writer that points a cue at a room (insert, update, the insert/replace RPCs, copy, import, a direct call) takes a FOR SHARE lock on that room row and
--     refuses a deleted one (KF003). Lock modes make the race safe in both orders: an assignment in flight blocks the delete until it commits (the count then sees it: in_use),
--     and a delete in flight blocks the assignment until it commits (the assignment then sees deleted_at: refused). A cue can never end up pointing at a deleted room.
--   * auditoriums trigger: a deleted room cannot be renamed (KF004); restore it first.
--
-- Additive and idempotent. No table, column or row is dropped, retyped or rewritten. Execute rights on the two functions are the service role only (the app's routes).
-- Existing triggers are replaced by create-or-replace/drop-and-recreate; same-event (KF001) and room-event immutability (KF002) behave as before.
-- ============================================================================
begin;

alter table auditoriums add column if not exists version integer not null default 1;
alter table auditoriums add column if not exists deleted_at timestamptz;

-- SECURITY DEFINER so the share lock works whatever role writes the cue; it reads one room row and nothing else.
create or replace function programs_auditorium_same_event()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare a_event uuid; a_deleted timestamptz;
begin
  if new.auditorium_id is null then
    return new;
  end if;
  if tg_op = 'UPDATE' and new.auditorium_id is not distinct from old.auditorium_id and new.event_id is not distinct from old.event_id then
    return new;
  end if;
  select event_id, deleted_at into a_event, a_deleted from auditoriums where id = new.auditorium_id for share;
  if not found or a_event is distinct from new.event_id then
    raise exception 'auditorium is not part of this event' using errcode = 'KF001';
  end if;
  if a_deleted is not null then
    raise exception 'auditorium is deleted' using errcode = 'KF003';
  end if;
  return new;
end;
$$;

-- A trigger function needs no EXECUTE for the roles that fire it; without this the SECURITY DEFINER function would be callable over /rest/v1/rpc.
revoke all on function programs_auditorium_same_event() from public, anon, authenticated;

drop trigger if exists programs_auditorium_same_event on programs;
create trigger programs_auditorium_same_event
  before insert or update of auditorium_id, event_id on programs
  for each row execute function programs_auditorium_same_event();

create or replace function auditoriums_no_edit_when_deleted()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if old.deleted_at is not null and (new.name is distinct from old.name) then
    raise exception 'a deleted auditorium cannot be renamed; restore it first' using errcode = 'KF004';
  end if;
  return new;
end;
$$;
drop trigger if exists auditoriums_no_edit_when_deleted on auditoriums;
create trigger auditoriums_no_edit_when_deleted
  before update of name on auditoriums
  for each row execute function auditoriums_no_edit_when_deleted();

create or replace function delete_auditorium(p_event_id uuid, p_id uuid, p_expected_version integer)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare a auditoriums%rowtype; n integer;
begin
  select * into a from auditoriums where id = p_id and event_id = p_event_id for update;
  if not found then return jsonb_build_object('status', 'not_found'); end if;
  if a.deleted_at is not null then return jsonb_build_object('status', 'already_deleted', 'row', to_jsonb(a)); end if;
  if a.version <> p_expected_version then return jsonb_build_object('status', 'conflict', 'row', to_jsonb(a)); end if;
  select count(*) into n from programs where auditorium_id = p_id;
  if n > 0 then return jsonb_build_object('status', 'in_use', 'uses', n, 'row', to_jsonb(a)); end if;
  update auditoriums set deleted_at = now(), version = version + 1 where id = p_id returning * into a;
  return jsonb_build_object('status', 'deleted', 'row', to_jsonb(a));
end;
$$;

create or replace function restore_auditorium(p_event_id uuid, p_id uuid, p_expected_version integer, p_allow_duplicate boolean)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare a auditoriums%rowtype; dup integer;
begin
  select * into a from auditoriums where id = p_id and event_id = p_event_id for update;
  if not found then return jsonb_build_object('status', 'not_found'); end if;
  if a.deleted_at is null then return jsonb_build_object('status', 'not_deleted', 'row', to_jsonb(a)); end if;
  if a.version <> p_expected_version then return jsonb_build_object('status', 'conflict', 'row', to_jsonb(a)); end if;
  select count(*) into dup from auditoriums x
    where x.event_id = p_event_id and x.deleted_at is null and x.id <> p_id
      and lower(regexp_replace(btrim(x.name), '\s+', ' ', 'g')) = lower(regexp_replace(btrim(a.name), '\s+', ' ', 'g'));
  if dup > 0 and not coalesce(p_allow_duplicate, false) then
    return jsonb_build_object('status', 'name_in_use', 'duplicates', dup, 'row', to_jsonb(a));
  end if;
  update auditoriums set deleted_at = null, version = version + 1 where id = p_id returning * into a;
  return jsonb_build_object('status', 'restored', 'row', to_jsonb(a));
end;
$$;

revoke all on function delete_auditorium(uuid, uuid, integer) from public, anon, authenticated;
revoke all on function restore_auditorium(uuid, uuid, integer, boolean) from public, anon, authenticated;
grant execute on function delete_auditorium(uuid, uuid, integer) to service_role;
grant execute on function restore_auditorium(uuid, uuid, integer, boolean) to service_role;

commit;
