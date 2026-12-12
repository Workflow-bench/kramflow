-- NOT RUN. Isolated database ONLY. Regression for 20261111090000_auditorium_event_move.sql (the room/event invariant when a cue's EVENT changes). One transaction, rolled back.
-- Every refused write is followed by a check that the original values are unchanged.
begin;
do $$
declare
  owner uuid := gen_random_uuid();
  ea uuid := gen_random_uuid(); eb uuid := gen_random_uuid(); ec uuid := gen_random_uuid();
  ra uuid := gen_random_uuid(); ra2 uuid := gen_random_uuid(); rb uuid := gen_random_uuid();
  sa text := 'zz-mv-a-' || substr(gen_random_uuid()::text, 1, 8);
  sb text := 'zz-mv-b-' || substr(gen_random_uuid()::text, 1, 8);
  p1 uuid := gen_random_uuid(); p2 uuid := gen_random_uuid(); p3 uuid := gen_random_uuid();
  failed boolean; ev uuid; rm uuid; nm text;
begin
  insert into auth.users (id, instance_id, aud, role, email) values (owner, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'zz-fx-' || owner || '@example.invalid');
  insert into events (id, owner_id, name) values (ea, owner, 'ZZ mv A'), (eb, owner, 'ZZ mv B'), (ec, owner, 'ZZ mv C');
  insert into auditoriums (id, event_id, name) values (ra, ea, 'Room A'), (ra2, ea, 'Room A2'), (rb, eb, 'Room B');
  insert into sessions (id, sheet_name, event_name, day_label, session_label, sort_order, event_id) values (sa, 'S', 'E', 'D', 'L', 1, ea), (sb, 'S', 'E', 'D', 'L', 1, eb);
  insert into programs (id, event_id, session_id, name, type, duration, sort_order, auditorium_id) values (p1, ea, sa, 'cue', 'item', 5, 1, ra);

  -- 1. EVENT-ONLY move with the room unchanged is refused, and nothing changes
  failed := false;
  begin update programs set event_id = eb where id = p1; exception when sqlstate 'KF001' then failed := true; end;
  if not failed then raise exception 'FAIL: event-only move left a foreign room link'; end if;
  select event_id, auditorium_id, name into ev, rm, nm from programs where id = p1;
  if ev <> ea or rm <> ra or nm <> 'cue' then raise exception 'FAIL: refused event move changed the row'; end if;

  -- 2. room-only change to a foreign room is refused; nothing changes
  failed := false;
  begin update programs set auditorium_id = rb where id = p1; exception when sqlstate 'KF001' then failed := true; end;
  if not failed then raise exception 'FAIL: room-only foreign change accepted'; end if;
  select event_id, auditorium_id into ev, rm from programs where id = p1;
  if ev <> ea or rm <> ra then raise exception 'FAIL: refused room change changed the row'; end if;

  -- 3. both identities changed: a mismatched pair is refused, a matching pair is allowed
  failed := false;
  begin update programs set event_id = ec, auditorium_id = rb where id = p1; exception when sqlstate 'KF001' then failed := true; end;
  if not failed then raise exception 'FAIL: mismatched event+room accepted'; end if;
  select event_id, auditorium_id into ev, rm from programs where id = p1;
  if ev <> ea or rm <> ra then raise exception 'FAIL: refused pair change changed the row'; end if;
  update programs set event_id = eb, session_id = sb, auditorium_id = rb where id = p1;
  select event_id, auditorium_id into ev, rm from programs where id = p1;
  if ev <> eb or rm <> rb then raise exception 'FAIL: a valid move to the other event with its room was refused'; end if;
  update programs set event_id = ea, session_id = sa, auditorium_id = ra where id = p1;

  -- 4. valid same-event room move, null, null-then-move, and an event move WITH null
  update programs set auditorium_id = ra2 where id = p1;
  update programs set auditorium_id = null where id = p1;
  update programs set event_id = eb, session_id = sb where id = p1;            -- null room: any event is fine
  update programs set event_id = ea, session_id = sa, auditorium_id = ra where id = p1;

  -- 5. ordinary field-only edits are never blocked
  update programs set name = 'renamed', duration = 9 where id = p1;
  if (select name from programs where id = p1) <> 'renamed' then raise exception 'FAIL: ordinary edit blocked'; end if;

  -- 6. an OLD bad reference (set up with the trigger off): field-only edits stay possible; moving it to the room's own event is fine; moving it anywhere else, or to another foreign room, is refused
  insert into programs (id, event_id, session_id, name, type, duration, sort_order) values (p2, ea, sa, 'legacy', 'item', 5, 2);
  alter table programs disable trigger programs_auditorium_same_event;
  update programs set auditorium_id = rb where id = p2;
  alter table programs enable trigger programs_auditorium_same_event;
  update programs set name = 'legacy edited', duration = 8 where id = p2;       -- neither identity changes: allowed
  failed := false;
  begin update programs set event_id = ec where id = p2; exception when sqlstate 'KF001' then failed := true; end;
  if not failed then raise exception 'FAIL: legacy cue moved to a third event'; end if;
  failed := false;
  begin update programs set auditorium_id = ra where id = p2; exception when sqlstate 'KF001' then failed := true; end;   -- A's room on an A cue is valid (re-pointing to a valid room is allowed)
  if failed then raise exception 'FAIL: legacy cue could not be pointed at its own valid room'; end if;
  alter table programs disable trigger programs_auditorium_same_event;
  update programs set auditorium_id = rb where id = p2;
  alter table programs enable trigger programs_auditorium_same_event;
  update programs set event_id = eb, session_id = sb where id = p2;            -- the room belongs to B: a move to B is valid
  select event_id, auditorium_id into ev, rm from programs where id = p2;
  if ev <> eb or rm <> rb then raise exception 'FAIL: legacy cue move to its room''s event was refused'; end if;

  -- 7. INSERT with a mismatched room is still refused; the room-event immutability trigger is still there
  failed := false;
  begin insert into programs (id, event_id, session_id, name, type, duration, sort_order, auditorium_id) values (p3, ea, sa, 'x', 'item', 5, 3, rb); exception when sqlstate 'KF001' then failed := true; end;
  if not failed then raise exception 'FAIL: insert with a foreign room accepted'; end if;
  failed := false;
  begin update auditoriums set event_id = eb where id = ra; exception when sqlstate 'KF002' then failed := true; end;
  if not failed then raise exception 'FAIL: room moved to another event'; end if;

  raise notice 'auditorium_event_move: all checks passed';
end $$;
rollback;
