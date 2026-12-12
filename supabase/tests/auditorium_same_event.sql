-- NOT RUN. Isolated database ONLY. Regression for 20261110090000_auditorium_same_event.sql. Everything happens inside one transaction that is rolled back.
-- 1. A cue of event A cannot be inserted with, or updated to, a room of event B (KF001); null and a room of its own event work.
-- 2. An update that leaves auditorium_id alone is never blocked, even for a cue that already holds an old foreign reference (set up with the trigger disabled).
-- 3. A room can never change event (KF002).
-- 4. Deleting a room sets the cue's reference to null (on delete set null) without tripping the check.
begin;
do $$
declare
  owner uuid := gen_random_uuid();
  ea uuid := gen_random_uuid(); eb uuid := gen_random_uuid();
  ra uuid := gen_random_uuid(); rb uuid := gen_random_uuid();
  sa text := 'zz-aud-a-' || substr(gen_random_uuid()::text, 1, 8);
  pid uuid := gen_random_uuid();
  failed boolean;
begin
  insert into auth.users (id, instance_id, aud, role, email) values (owner, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'zz-fx-' || owner || '@example.invalid');
  insert into events (id, owner_id, name) values (ea, owner, 'ZZ aud A'), (eb, owner, 'ZZ aud B');
  insert into auditoriums (id, event_id, name) values (ra, ea, 'Room A'), (rb, eb, 'Room B');
  insert into sessions (id, sheet_name, event_name, day_label, session_label, sort_order, event_id) values (sa, 'S', 'E', 'D', 'L', 1, ea);
  -- 1. own room and null work
  insert into programs (id, event_id, session_id, name, type, duration, sort_order, auditorium_id) values (pid, ea, sa, 'own room', 'item', 5, 1, ra);
  update programs set auditorium_id = null where id = pid;
  update programs set auditorium_id = ra where id = pid;
  -- foreign room refused on UPDATE
  failed := false;
  begin update programs set auditorium_id = rb where id = pid; exception when sqlstate 'KF001' then failed := true; end;
  if not failed then raise exception 'FAIL: foreign room accepted on update'; end if;
  -- foreign room refused on INSERT
  failed := false;
  begin insert into programs (id, event_id, session_id, name, type, duration, sort_order, auditorium_id) values (gen_random_uuid(), ea, sa, 'foreign', 'item', 5, 2, rb); exception when sqlstate 'KF001' then failed := true; end;
  if not failed then raise exception 'FAIL: foreign room accepted on insert'; end if;
  -- a missing room is refused (the check reports it as not part of the event; the foreign key remains underneath)
  failed := false;
  begin update programs set auditorium_id = gen_random_uuid() where id = pid; exception when sqlstate 'KF001' then failed := true; when foreign_key_violation then failed := true; end;
  if not failed then raise exception 'FAIL: missing room accepted'; end if;
  -- 2. an old foreign reference does not block an unrelated edit
  alter table programs disable trigger programs_auditorium_same_event;
  update programs set auditorium_id = rb where id = pid;
  alter table programs enable trigger programs_auditorium_same_event;
  update programs set name = 'renamed while holding an old foreign room' where id = pid;
  failed := false;
  begin update programs set auditorium_id = rb, name = 'x' where id = pid; exception when sqlstate 'KF001' then failed := true; end;
  if failed then raise exception 'FAIL: unchanged reference was blocked'; end if;
  -- 3. a room cannot change event
  failed := false;
  begin update auditoriums set event_id = eb where id = ra; exception when sqlstate 'KF002' then failed := true; end;
  if not failed then raise exception 'FAIL: room moved to another event'; end if;
  -- 4. deleting a room clears the reference
  update programs set auditorium_id = null where id = pid;
  update programs set auditorium_id = ra where id = pid;
  delete from auditoriums where id = ra;
  if (select auditorium_id from programs where id = pid) is not null then raise exception 'FAIL: delete did not clear the reference'; end if;
  raise notice 'auditorium_same_event: all checks passed';
end $$;
rollback;
