-- KF-11: a finished session must stay finished when a cue is added to it.
--
-- Finish stores the session's position as "last cue + 1" in live_state.progress_by_session[session].currentOrder, and every reader treats a position beyond the cue count as "finished". A cue added
-- afterwards (a new cue, an import, a restore from Deleted cues) raises the count, so the stored position then points AT the new cue: the new cue silently became the live one and the show was no
-- longer finished.
--
-- This trigger keeps the position beyond the count: when cues are inserted into a session whose stored position was beyond its cue count BEFORE the insert, the position is moved to the new
-- "last cue + 1" (exactly count + 1, so Previous from the finished position still lands on the last cue) and live_state.version is bumped, so every screen and every in-flight command sees the change.
-- A session that is running (position inside its cues, including on the last cue), never started or reset, and every other session and event, are untouched. One statement-level trigger with a
-- transition table, so a multi-row insert (import, group restore) is handled as one change.
--
-- Safe to apply on an existing database: it only adds a trigger function and a trigger; it changes no existing row. Re-running it is harmless.

begin;

create or replace function public.keep_finished_position_on_cue_insert()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  g record;
  total integer;
begin
  for g in
    select i.event_id, i.session_id, count(*)::integer as added
      from inserted i
     where i.event_id is not null and i.session_id is not null
     group by i.event_id, i.session_id
  loop
    select count(*)::integer into total from public.programs p where p.event_id = g.event_id and p.session_id = g.session_id;
    update public.live_state ls
       set progress_by_session = jsonb_set(ls.progress_by_session, array[g.session_id, 'currentOrder'], to_jsonb(total + 1)),
           version = ls.version + 1,
           updated_at = now()
     where ls.event_id = g.event_id
       and jsonb_typeof(ls.progress_by_session -> g.session_id -> 'currentOrder') = 'number'
       and (ls.progress_by_session -> g.session_id ->> 'currentOrder')::numeric > total - g.added;
  end loop;
  return null;
end;
$$;

revoke all on function public.keep_finished_position_on_cue_insert() from public, anon, authenticated;

drop trigger if exists keep_finished_position_on_cue_insert on public.programs;
create trigger keep_finished_position_on_cue_insert
  after insert on public.programs
  referencing new table as inserted
  for each statement
  execute function public.keep_finished_position_on_cue_insert();

commit;
