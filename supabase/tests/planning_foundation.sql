-- Regression script for supabase/migrations/20261029090000_planning_foundation.sql.
--
-- NOT RUN. It needs an ISOLATED database that has the app schema and the migration applied (never the shared
-- demo/production project). Until someone authorizes such a database, the only checks on this migration are the
-- static source assertions in lib/server/planning-foundation-migration.test.ts, which are not database proof, and the
-- route tests, which use in-memory fakes. KF-287 (viewer contact exposure at the database and realtime level) stays OPEN
-- until this script has been run and has reached its final notice.
--
-- One transaction, rolled back. Each block raises on failure.
begin;

do $$
declare
  owner uuid := gen_random_uuid();
  editor uuid := gen_random_uuid();
  viewer uuid := gen_random_uuid();
  outsider uuid := gen_random_uuid();
  ev uuid;
  ev2 uuid;
  ev3 uuid;
  sess text := 'pf-' || gen_random_uuid()::text;
  prog uuid;
  n integer;
  r jsonb;
begin
  insert into auth.users (id, email) values (owner, 'owner@example.test'), (editor, 'editor@example.test'), (viewer, 'viewer@example.test'), (outsider, 'outsider@example.test');
  insert into events (owner_id, name) values (owner, 'planning_foundation regression') returning id into ev;
  insert into event_collaborators (event_id, user_id, role, status, accepted_at, invited_email) values (ev, editor, 'editor', 'accepted', now(), 'editor@example.test'), (ev, viewer, 'viewer', 'accepted', now(), 'viewer@example.test');
  insert into sessions (id, event_id, sheet_name, event_name, day_label, session_label, sort_order) values (sess, ev, 's', 'e', 'Day 1', 'A', 0);

  -- 1. The contact never stays on the programs row, whoever writes it.
  insert into programs (event_id, session_id, name, presenter, presenter_contact, duration, sort_order)
  values (ev, sess, 'Keynote', 'Asha', 'asha@example.org', 10, 0) returning id into prog;
  if (select presenter_contact from programs where id = prog) is not null then raise exception 'FAIL contact stayed on the row after insert'; end if;
  if (select presenter_contact from program_contacts where program_id = prog) <> 'asha@example.org' then raise exception 'FAIL contact not stored in the restricted table'; end if;

  update programs set presenter_contact = 'new@example.org' where id = prog;
  if (select presenter_contact from programs where id = prog) is not null then raise exception 'FAIL contact stayed on the row after update'; end if;
  if (select presenter_contact from program_contacts where program_id = prog) <> 'new@example.org' then raise exception 'FAIL restricted copy not updated'; end if;

  -- an update that does not mention the column leaves the restricted copy alone
  update programs set name = 'Keynote 2' where id = prog;
  if (select count(*) from program_contacts where program_id = prog) <> 1 then raise exception 'FAIL unrelated update disturbed the restricted copy'; end if;

  -- explicit clear (null) removes it
  update programs set presenter_contact = null where id = prog;
  if (select count(*) from program_contacts where program_id = prog) <> 0 then raise exception 'FAIL clearing the contact left the restricted copy'; end if;

  -- deleting the program removes any restricted copy
  update programs set presenter_contact = 'again@example.org' where id = prog;
  delete from programs where id = prog;
  if (select count(*) from program_contacts where program_id = prog) <> 0 then raise exception 'FAIL restricted copy survived the program'; end if;

  -- 2. Who can read it: editors and the owner, not viewers or outsiders; nobody can write it from the browser.
  insert into programs (event_id, session_id, name, presenter_contact, duration, sort_order) values (ev, sess, 'Panel', 'p@example.org', 5, 1) returning id into prog;
  perform set_config('request.jwt.claims', json_build_object('sub', viewer, 'role', 'authenticated')::text, true);
  set local role authenticated;
  select count(*) into n from program_contacts where event_id = ev;
  if n <> 0 then raise exception 'FAIL a viewer can read contacts (% rows)', n; end if;
  begin insert into program_contacts (program_id, event_id, presenter_contact) values (gen_random_uuid(), ev, 'x'); raise exception 'FAIL browser role could insert a contact';
  exception when insufficient_privilege then null; end;
  reset role;

  perform set_config('request.jwt.claims', json_build_object('sub', editor, 'role', 'authenticated')::text, true);
  set local role authenticated;
  select count(*) into n from program_contacts where event_id = ev;
  if n <> 1 then raise exception 'FAIL an editor cannot read contacts (% rows)', n; end if;
  reset role;

  perform set_config('request.jwt.claims', json_build_object('sub', outsider, 'role', 'authenticated')::text, true);
  set local role authenticated;
  select count(*) into n from program_contacts where event_id = ev;
  if n <> 0 then raise exception 'FAIL a non-member can read contacts'; end if;
  reset role;

  -- 3. One running LIVE run per show.
  insert into runs (event_id, show_id, kind, basis_kind, basis_hash, basis_snapshot) values (ev, sess, 'live', 'draft', repeat('a', 64), '{}');
  begin insert into runs (event_id, show_id, kind, basis_kind, basis_hash, basis_snapshot) values (ev, sess, 'live', 'draft', repeat('b', 64), '{}'); raise exception 'FAIL second running live run allowed';
  exception when unique_violation then null; end;
  insert into runs (event_id, show_id, kind, basis_kind, basis_hash, basis_snapshot) values (ev, sess, 'rehearsal', 'draft', repeat('c', 64), '{}');   -- a rehearsal alongside is fine
  begin delete from sessions where id = sess; raise exception 'FAIL a show with runs was hard-deleted';
  exception when foreign_key_violation then null; end;

  -- 4. Constraints.
  begin update events set time_format = '25h' where id = ev; raise exception 'FAIL bad time_format accepted';
  exception when check_violation then null; end;
  begin update share_links set audience = 'everyone' where event_id = ev; exception when check_violation then null; end;
  begin update sessions set archive_reason = repeat('x', 501) where id = sess; raise exception 'FAIL over-long reason accepted';
  exception when check_violation then null; end;

  -- 4b. Cancellation metadata cannot outlive the cancellation, whoever writes it.
  update programs set status = 'cut', cancelled_at = now(), cancel_reason = 'Speaker withdrew' where id = prog;
  update programs set status = 'confirmed' where id = prog;
  if (select cancel_reason from programs where id = prog) is not null or (select cancelled_at from programs where id = prog) is not null then raise exception 'FAIL cancellation reason survived a status change away from cut'; end if;
  update programs set status = 'cut', cancelled_at = now(), cancel_reason = 'again' where id = prog;
  if (select cancel_reason from programs where id = prog) <> 'again' then raise exception 'FAIL a cancelled cue lost its reason'; end if;

  -- 5. Owner transfer: refuses non-members, transfers atomically, old owner becomes editor, last owner cannot vanish.
  r := transfer_event_owner(ev, owner, outsider);
  if r->>'status' <> 'target_not_member' then raise exception 'FAIL transfer to a non-member: %', r; end if;
  r := transfer_event_owner(ev, editor, viewer);
  if r->>'status' <> 'not_owner' then raise exception 'FAIL transfer by a non-owner: %', r; end if;
  -- 5a. Identity unavailable: refuse, write nothing (owner, collaborators and the target's row are untouched).
  update auth.users set email = null where id = owner;
  r := transfer_event_owner(ev, owner, editor);
  if r->>'status' <> 'owner_email_unavailable' then raise exception 'FAIL transfer with no owner email: %', r; end if;
  update auth.users set email = '   ' where id = owner;
  r := transfer_event_owner(ev, owner, editor);
  if r->>'status' <> 'owner_email_unavailable' then raise exception 'FAIL transfer with blank owner email: %', r; end if;
  if (select owner_id from events where id = ev) <> owner then raise exception 'FAIL refused transfer changed the owner'; end if;
  if not exists (select 1 from event_collaborators where event_id = ev and user_id = editor and status = 'accepted') then raise exception 'FAIL refused transfer removed the target membership'; end if;
  if exists (select 1 from event_collaborators where event_id = ev and user_id = owner) then raise exception 'FAIL refused transfer wrote a row for the owner'; end if;
  update auth.users set email = 'owner@example.test' where id = owner;
  -- 5b. The authoritative email is what is stored; a successful transfer.
  r := transfer_event_owner(ev, owner, editor);
  if r->>'status' <> 'transferred' then raise exception 'FAIL transfer: %', r; end if;
  if (select owner_id from events where id = ev) <> editor then raise exception 'FAIL owner not changed'; end if;
  if (select role from event_collaborators where event_id = ev and user_id = owner) <> 'editor' then raise exception 'FAIL old owner not kept as editor'; end if;
  if (select invited_email from event_collaborators where event_id = ev and user_id = owner) <> 'owner@example.test' then raise exception 'FAIL old owner row has the wrong email'; end if;
  if (select status from event_collaborators where event_id = ev and user_id = owner) <> 'accepted' then raise exception 'FAIL old owner row not accepted'; end if;
  if exists (select 1 from event_collaborators where event_id = ev and user_id = editor) then raise exception 'FAIL new owner still listed as collaborator'; end if;
  -- the previous owner is fenced out now
  r := transfer_event_owner(ev, owner, viewer);
  if r->>'status' <> 'not_owner' then raise exception 'FAIL stale owner could transfer again: %', r; end if;

  -- 5c. The old owner already HAS a collaborator row (viewer, pending, other email): the INSERT constraint is checked
  --     before ON CONFLICT, so this must still work, end as accepted editor, and keep exactly one row.
  insert into events (owner_id, name) values (owner, 'transfer with existing row') returning id into ev2;
  insert into event_collaborators (event_id, user_id, role, status, invited_email) values
    (ev2, owner, 'viewer', 'pending', 'old-invite@example.test'),
    (ev2, editor, 'editor', 'accepted', 'editor@example.test');
  r := transfer_event_owner(ev2, owner, editor);
  if r->>'status' <> 'transferred' then raise exception 'FAIL transfer with existing old-owner row: %', r; end if;
  select count(*) into n from event_collaborators where event_id = ev2 and user_id = owner;
  if n <> 1 then raise exception 'FAIL old owner has % rows', n; end if;
  if (select role || status from event_collaborators where event_id = ev2 and user_id = owner) <> 'editoraccepted' then raise exception 'FAIL existing row not made accepted editor'; end if;
  if exists (select 1 from event_collaborators where event_id = ev2 and user_id = editor) then raise exception 'FAIL new owner still a collaborator (existing-row case)'; end if;

  -- 5d. Rollback: a failure after the owner update leaves nothing changed (constraint trips on the old owner row insert).
  insert into events (owner_id, name) values (owner, 'transfer rollback') returning id into ev3;
  insert into event_collaborators (event_id, user_id, role, status, invited_email) values (ev3, editor, 'editor', 'accepted', 'editor@example.test');
  create function pg_temp.pf_force_fail() returns trigger language plpgsql as $f$
    begin if new.role = 'editor' and new.event_id in (select id from events where name = 'transfer rollback') then raise exception 'forced' using errcode = 'P0001'; end if; return new; end $f$;
  create trigger pf_force_fail before insert on event_collaborators for each row execute function pg_temp.pf_force_fail();
  begin
    r := transfer_event_owner(ev3, owner, editor);
    raise exception 'FAIL forced failure did not abort';
  exception when sqlstate 'P0001' then null; end;
  drop trigger pf_force_fail on event_collaborators;
  if (select owner_id from events where id = ev3) <> owner then raise exception 'FAIL owner changed after failed transfer'; end if;
  if not exists (select 1 from event_collaborators where event_id = ev3 and user_id = editor and status = 'accepted') then raise exception 'FAIL target membership lost after failed transfer'; end if;

  -- 6. The scoped-grants table is closed to browser roles.
  perform set_config('request.jwt.claims', json_build_object('sub', viewer, 'role', 'authenticated')::text, true);
  set local role authenticated;
  begin perform 1 from event_member_scopes limit 1; raise exception 'FAIL browser role can read event_member_scopes';
  exception when insufficient_privilege then null; end;
  reset role;

  raise notice 'planning_foundation: all expectations held';
end;
$$;

rollback;
