-- ============================================================================
-- Settings 03 repair: the room/event rule also covers a cue's EVENT, not only its room.
--
-- 20261110090000_auditorium_same_event.sql made programs_auditorium_same_event() run on INSERT or UPDATE OF auditorium_id and return early when the room was unchanged. An UPDATE that moves a
-- cue to another event while leaving its room alone (UPDATE programs SET event_id = ...) therefore skipped the check and left a cue pointing at another event's room. Row-level security stops an
-- ordinary end-user JWT from doing that, so this is a gap in the database backstop for privileged writers, not an end-user bypass; it is closed here for every writer.
--
-- The check now runs when EITHER auditorium_id OR event_id changes, and the room is validated against NEW.event_id. An UPDATE that changes neither (an ordinary edit, including of a cue that still holds an
-- old bad reference) is never blocked. null stays "No auditorium". A cue that moves with a non-null room needs that room to belong to the event it moves to.
--
-- A forward repair, not an edit of the earlier file (which is already applied wherever it has been run): create or replace + drop/create trigger, same names. Nothing is dropped or rewritten except the
-- trigger and function themselves, no data is touched, and it can be re-run. PREPARED, NOT APPLIED to any shared or hosted database.
-- ============================================================================
begin;

create or replace function programs_auditorium_same_event()
returns trigger
language plpgsql
as $$
begin
  if new.auditorium_id is null then
    return new;
  end if;
  if tg_op = 'UPDATE'
     and new.auditorium_id is not distinct from old.auditorium_id
     and new.event_id is not distinct from old.event_id then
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
  before insert or update of auditorium_id, event_id on programs
  for each row execute function programs_auditorium_same_event();

commit;
