-- Isolated database ONLY. Regression for 20261112100000_auditorium_delete_restore.sql. One transaction, rolled back. Every refusal is followed by a check that nothing changed.
-- Needs one row in auth.users (the QA stacks have them). The concurrent assignment-versus-delete race needs two sessions and is exercised by
-- the two-session script next to this file's handoff (integration/run-delete-race.mjs), not here.
begin;
do $$
declare
  owner uuid := (select id from auth.users limit 1);
  ea uuid := gen_random_uuid(); eb uuid := gen_random_uuid();
  r1 uuid := gen_random_uuid(); r2 uuid := gen_random_uuid(); r3 uuid := gen_random_uuid(); rb uuid := gen_random_uuid();
  sa text := 'zz-ad-a-' || substr(gen_random_uuid()::text, 1, 8);
  p1 uuid := gen_random_uuid(); p2 uuid := gen_random_uuid();
  res jsonb; failed boolean; v integer; n integer; st text;
begin
  if owner is null then raise exception 'FAIL: no auth.users row to own the fixture event'; end if;
  insert into events (id, owner_id, name) values (ea, owner, 'ZZ ad A'), (eb, owner, 'ZZ ad B');
  insert into auditoriums (id, event_id, name) values (r1, ea, 'Main Hall'), (r2, ea, 'Side Room'), (r3, ea, 'Spare'), (rb, eb, 'B Hall');
  insert into sessions (id, sheet_name, event_name, day_label, session_label, sort_order, event_id) values (sa, 'S', 'E', 'D', 'L', 1, ea);
  insert into programs (id, event_id, session_id, name, type, duration, sort_order, auditorium_id) values (p1, ea, sa, 'cue one', 'item', 5, 1, r1);

  -- 1. unused room deletes: same id, deleted_at set, version bumped
  res := delete_auditorium(ea, r3, 1);
  if res->>'status' <> 'deleted' then raise exception 'FAIL 1: unused room not deleted: %', res; end if;
  select version, (deleted_at is not null)::int into v, n from auditoriums where id = r3;
  if v <> 2 or n <> 1 then raise exception 'FAIL 1: bad stored state'; end if;

  -- 2. in-use room is refused with the count and is unchanged; the cue keeps its room
  res := delete_auditorium(ea, r1, 1);
  if res->>'status' <> 'in_use' or (res->>'uses')::int <> 1 then raise exception 'FAIL 2: in-use room not blocked: %', res; end if;
  select version, (deleted_at is not null)::int into v, n from auditoriums where id = r1;
  if v <> 1 or n <> 0 then raise exception 'FAIL 2: refused delete changed the room'; end if;
  if (select auditorium_id from programs where id = p1) <> r1 then raise exception 'FAIL 2: cue lost its room'; end if;

  -- 3. stale version, wrong event, repeat delete
  res := delete_auditorium(ea, r2, 7);
  if res->>'status' <> 'conflict' then raise exception 'FAIL 3a: stale version: %', res; end if;
  res := delete_auditorium(eb, r2, 1);
  if res->>'status' <> 'not_found' then raise exception 'FAIL 3b: other event could delete: %', res; end if;
  res := delete_auditorium(ea, r3, 2);
  if res->>'status' <> 'already_deleted' then raise exception 'FAIL 3c: repeat delete: %', res; end if;
  if (select version from auditoriums where id = r3) <> 2 then raise exception 'FAIL 3c: repeat delete changed the version'; end if;

  -- 4. a deleted room cannot be assigned: insert and update both refuse (KF003); the cue is unchanged
  failed := false;
  begin insert into programs (id, event_id, session_id, name, type, duration, sort_order, auditorium_id) values (p2, ea, sa, 'cue two', 'item', 5, 2, r3); exception when sqlstate 'KF003' then failed := true; end;
  if not failed then raise exception 'FAIL 4a: insert onto a deleted room accepted'; end if;
  failed := false;
  begin update programs set auditorium_id = r3 where id = p1; exception when sqlstate 'KF003' then failed := true; end;
  if not failed then raise exception 'FAIL 4b: update onto a deleted room accepted'; end if;
  if (select auditorium_id from programs where id = p1) <> r1 then raise exception 'FAIL 4: refused assignment changed the cue'; end if;
  -- the insert RPC (a direct writer) is covered by the same trigger
  failed := false;
  begin
    perform insert_program_into_partition(ea, sa, null, null, 'item', 'rpc cue', null, null, null, null, 5, null, null, false, false, null, false, false, null, null, null, null, null, null, 'draft', null, r3, false);
  exception when sqlstate 'KF003' then failed := true; end;
  if not failed then raise exception 'FAIL 4c: insert RPC accepted a deleted room'; end if;

  -- 5. a deleted room cannot be renamed (KF004), the name is unchanged
  failed := false;
  begin update auditoriums set name = 'Renamed', version = version + 1 where id = r3; exception when sqlstate 'KF004' then failed := true; end;
  if not failed then raise exception 'FAIL 5: deleted room renamed'; end if;
  if (select name from auditoriums where id = r3) <> 'Spare' then raise exception 'FAIL 5: name changed'; end if;
  -- an active room still renames
  update auditoriums set name = 'Side Room 2', version = version + 1 where id = r2;

  -- 6. restore: same id, active again, version bumped, assignable again
  res := restore_auditorium(ea, r3, 2, false);
  if res->>'status' <> 'restored' then raise exception 'FAIL 6: restore: %', res; end if;
  if (select deleted_at from auditoriums where id = r3) is not null or (select version from auditoriums where id = r3) <> 3 then raise exception 'FAIL 6: restore state'; end if;
  update programs set auditorium_id = r3 where id = p1;
  update programs set auditorium_id = r1 where id = p1;
  res := restore_auditorium(ea, r3, 3, false);
  if res->>'status' <> 'not_deleted' then raise exception 'FAIL 6b: restoring an active room: %', res; end if;

  -- 7. restore name collision: refused unless both are explicitly kept; same id either way
  res := delete_auditorium(ea, r3, 3);
  insert into auditoriums (id, event_id, name) values (gen_random_uuid(), ea, '  spare ');
  res := restore_auditorium(ea, r3, 4, false);
  if res->>'status' <> 'name_in_use' or (res->>'duplicates')::int <> 1 then raise exception 'FAIL 7a: collision not reported: %', res; end if;
  if (select deleted_at from auditoriums where id = r3) is null then raise exception 'FAIL 7a: refused restore changed the room'; end if;
  res := restore_auditorium(ea, r3, 4, true);
  if res->>'status' <> 'restored' or (res->'row'->>'id')::uuid <> r3 then raise exception 'FAIL 7b: explicit restore: %', res; end if;

  -- 8. the room cannot be moved, and event-only cue moves still obey same-event (existing invariants unchanged)
  failed := false;
  begin update auditoriums set event_id = eb where id = r2; exception when sqlstate 'KF002' then failed := true; end;
  if not failed then raise exception 'FAIL 8a: room moved events'; end if;
  failed := false;
  begin update programs set auditorium_id = rb where id = p1; exception when sqlstate 'KF001' then failed := true; end;
  if not failed then raise exception 'FAIL 8b: foreign room accepted'; end if;

  -- 9. execute rights: signed-in and anonymous roles cannot call the lifecycle functions
  set local role authenticated;
  failed := false;
  begin perform delete_auditorium(ea, r2, 2); exception when insufficient_privilege then failed := true; end;
  reset role;
  if not failed then raise exception 'FAIL 9a: authenticated could delete'; end if;
  set local role authenticated;
  failed := false;
  begin perform restore_auditorium(ea, r2, 2, true); exception when insufficient_privilege then failed := true; end;
  reset role;
  if not failed then raise exception 'FAIL 9b: authenticated could restore'; end if;
  set local role anon;
  failed := false;
  begin perform delete_auditorium(ea, r2, 2); exception when insufficient_privilege then failed := true; end;
  reset role;
  if not failed then raise exception 'FAIL 9c: anon could delete'; end if;
end
$$;
rollback;
