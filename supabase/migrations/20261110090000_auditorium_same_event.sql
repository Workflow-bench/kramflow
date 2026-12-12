-- ============================================================================
-- Settings 03 (Auditoriums): a cue may only reference a room of ITS OWN event, enforced where it cannot be bypassed.
--
-- Before this, programs.auditorium_id was a plain foreign key to auditoriums(id): it proved the room EXISTS, not that it belongs to the cue's event. An editor of event A who knew
-- a room id of event B could store it on an A cue through the update route or the insert RPC (both returned success). The routes now refuse it first with a clear answer; this
-- migration is the backstop for every writer, including the insert RPCs called directly.
--
-- 1. programs: BEFORE INSERT OR UPDATE OF auditorium_id. A non-null auditorium must belong to NEW.event_id, else error KF001 and nothing is written. null stays the explicit
--    "No auditorium". An UPDATE that leaves auditorium_id as it was is never blocked, so a cue that already holds an old foreign reference can still be edited (it cannot be
--    re-pointed at another foreign room, and a copy of it fails closed instead of spreading the bad reference).
-- 2. auditoriums: the owning event can never change (error KF002), so a room cannot be moved to another event and Rename can never change event identity.
-- 3. auditoriums.version: the baseline for Rename (one conditional UPDATE ... WHERE version = expected).
--
-- PREPARED, NOT APPLIED to any shared or hosted database. Additive and idempotent: no table, column or data is dropped, retyped or rewritten; triggers are dropped only to be recreated.
-- ============================================================================
begin;

alter table auditoriums add column if not exists version integer not null default 1;

create or replace function programs_auditorium_same_event()
returns trigger
language plpgsql
as $$
begin
  if new.auditorium_id is null then
    return new;
  end if;
  if tg_op = 'UPDATE' and new.auditorium_id is not distinct from old.auditorium_id then
    return new;
  end if;
  if not exists (select 1 from auditoriums a where a.id = new.auditorium_id and a.event_id = new.event_id) then
    raise exception 'auditorium is not part of this event' using errcode = 'KF001';
  end if;
  return new;
end;
$$;

drop trigger if exists programs_auditorium_same_event on programs;
create trigger programs_auditorium_same_event
  before insert or update of auditorium_id on programs
  for each row execute function programs_auditorium_same_event();

create or replace function auditoriums_event_is_fixed()
returns trigger
language plpgsql
as $$
begin
  if new.event_id is distinct from old.event_id then
    raise exception 'an auditorium cannot move to another event' using errcode = 'KF002';
  end if;
  return new;
end;
$$;

drop trigger if exists auditoriums_event_is_fixed on auditoriums;
create trigger auditoriums_event_is_fixed
  before update of event_id on auditoriums
  for each row execute function auditoriums_event_is_fixed();

commit;
