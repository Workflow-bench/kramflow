-- KF-05 on a disposable database: a deleted cue keeps its RESTRICTED presenter contact, nobody gains access to it through the Deleted-cues table, and every delete is all-or-nothing.
-- Run by CI against the isolated local stack (never a hosted database). Everything is rolled back. Fails loudly (ON_ERROR_STOP + raise exception) on the first broken expectation.
\set ON_ERROR_STOP on
begin;

create temp table t as select gen_random_uuid() owner_a, gen_random_uuid() editor_b, gen_random_uuid() viewer_c, gen_random_uuid() pending_d, gen_random_uuid() outsider, gen_random_uuid() other_owner,
  gen_random_uuid() ev, gen_random_uuid() ev_other, gen_random_uuid() p1, gen_random_uuid() p2, gen_random_uuid() po, gen_random_uuid() boom, gen_random_uuid() boom2, gen_random_uuid() g1, gen_random_uuid() g2, gen_random_uuid() rb, gen_random_uuid() rc, gen_random_uuid() rp, gen_random_uuid() tailc, gen_random_uuid() part,
  'kf05-asha@example.test'::text c1, 'kf05-other@example.test'::text c_other, 'kf05-boom@example.test'::text c_boom, 'kf05-g1@example.test'::text cg1, 'kf05-g2@example.test'::text cg2;
grant select on t to public;
create temp table res (label text, n bigint);
grant all on res to public;

insert into auth.users (id, instance_id, aud, role, email)
  select u.id, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', u.id || '@example.invalid'
    from t, lateral (values (owner_a), (editor_b), (viewer_c), (pending_d), (outsider), (other_owner)) u(id);
insert into events (id, owner_id, name) select ev, owner_a, 'KF05 main' from t;
insert into events (id, owner_id, name) select ev_other, other_owner, 'KF05 other' from t;
insert into event_collaborators (event_id, user_id, role, status, invited_email) select ev, editor_b, 'editor', 'accepted', 'b@example.invalid' from t;
insert into event_collaborators (event_id, user_id, role, status, invited_email) select ev, viewer_c, 'viewer', 'accepted', 'c@example.invalid' from t;
insert into event_collaborators (event_id, user_id, role, status, invited_email) select ev, pending_d, 'editor', 'pending', 'd@example.invalid' from t;
insert into sessions (id, sheet_name, event_name, day_label, session_label, event_id) select 'kf05-s-' || ev, 's', 'e', 'Day 1', 'Main', ev from t;
insert into sessions (id, sheet_name, event_name, day_label, session_label, event_id) select 'kf05-o-' || ev_other, 's', 'e', 'Day 1', 'Main', ev_other from t;
insert into programs (id, sort_order, session_id, name, event_id, presenter_contact) select p1, 1, 'kf05-s-' || ev, 'Keynote', ev, c1 from t;
insert into programs (id, sort_order, session_id, name, event_id) select p2, 2, 'kf05-s-' || ev, 'Closing', ev from t;
insert into programs (id, sort_order, session_id, name, event_id, presenter_contact) select po, 1, 'kf05-o-' || ev_other, 'Other event cue', ev_other, c_other from t;

-- 0. The contact really lives in the restricted table, not on the row.
do $$ declare x t%rowtype; begin select * into x from t;
  if (select presenter_contact from programs where id = x.p1) is not null then raise exception 'the contact is still on the programs row'; end if;
  if (select presenter_contact from program_contacts where program_id = x.p1) is distinct from x.c1 then raise exception 'the contact is not in program_contacts'; end if;
end $$;

-- 1. Policy shape: both tables are read by exactly the same rule, and no signed-in role can write either.
do $$ begin
  if (select count(*) from pg_policies where tablename = 'program_trash' and cmd = 'SELECT' and qual like '%has_event_edit_access%') <> 1 then raise exception 'program_trash must have exactly the editor-read policy'; end if;
  if (select count(*) from pg_policies where tablename = 'program_contacts' and cmd = 'SELECT' and qual like '%has_event_edit_access%') <> 1 then raise exception 'program_contacts must have exactly the editor-read policy'; end if;
  if (select count(*) from pg_policies where tablename in ('program_trash', 'program_contacts') and cmd <> 'SELECT') <> 0 then raise exception 'a write policy exists on a restricted table'; end if;
  if has_table_privilege('authenticated', 'program_trash', 'insert, update, delete') or has_table_privilege('authenticated', 'program_contacts', 'insert, update, delete') then raise exception 'authenticated can write a restricted table'; end if;
  if has_table_privilege('anon', 'program_trash', 'select') or has_table_privilege('anon', 'program_contacts', 'select') then raise exception 'anon can read a restricted table'; end if;
  if has_function_privilege('anon', 'delete_program_to_trash(uuid,uuid,uuid,text)', 'execute') or has_function_privilege('authenticated', 'delete_program_to_trash(uuid,uuid,uuid,text)', 'execute') then raise exception 'delete_program_to_trash is callable by a signed-in role'; end if;
  if not has_function_privilege('service_role', 'delete_program_to_trash(uuid,uuid,uuid,text)', 'execute') then raise exception 'service_role cannot run delete_program_to_trash'; end if;
  if has_function_privilege('anon', 'restore_program_from_trash(uuid,uuid,uuid)', 'execute') or has_function_privilege('authenticated', 'restore_program_from_trash(uuid,uuid,uuid)', 'execute') then raise exception 'restore_program_from_trash is callable by a signed-in role'; end if;
  if not has_function_privilege('service_role', 'restore_program_from_trash(uuid,uuid,uuid)', 'execute') then raise exception 'service_role cannot run restore_program_from_trash'; end if;
  if has_function_privilege('anon', 'ops_delete_cues(uuid,uuid,text,jsonb)', 'execute') or has_function_privilege('authenticated', 'ops_delete_cues(uuid,uuid,text,jsonb)', 'execute') then raise exception 'ops_delete_cues is callable by a signed-in role'; end if;
end $$;

-- 2. Single delete: one call snapshots the contact and removes the cue.
do $$ declare x t%rowtype; r jsonb; begin select * into x from t;
  r := delete_program_to_trash(x.p1, x.ev, x.owner_a, 'Owner A');
  if r->>'status' <> 'ok' then raise exception 'delete failed: %', r; end if;
  if exists (select 1 from programs where id = x.p1) then raise exception 'the cue is still there'; end if;
  if exists (select 1 from program_contacts where program_id = x.p1) then raise exception 'the contact row survived the delete'; end if;
  if (select count(*) from program_trash where program_id = x.p1) <> 1 then raise exception 'expected one snapshot'; end if;
  if (select snapshot->>'presenter_contact' from program_trash where program_id = x.p1) is distinct from x.c1 then raise exception 'the snapshot lost the contact'; end if;
  if (select sort_order from programs where id = x.p2) <> 1 then raise exception 'the remaining cue was not renumbered'; end if;
  if (delete_program_to_trash(x.p1, x.ev, x.owner_a, 'Owner A'))->>'status' <> 'not_found' then raise exception 'a second delete must say not_found'; end if;
  perform delete_program_to_trash(x.po, x.ev_other, x.other_owner, 'Other Owner'); -- the OTHER event's cue is deleted too, so its snapshot exists for the cross-event checks
end $$;

-- 3. ROLE MATRIX on the real policies. Each actor counts what it can read of the Deleted-cues table and the restricted contact table, and how many of those rows carry the contact text.
create or replace function pg_temp.probe(label text, who uuid) returns void language plpgsql as $$
declare x t%rowtype; begin select * into x from t;
  insert into res select label || ':trash_rows', count(*) from program_trash where event_id in (x.ev, x.ev_other);
  insert into res select label || ':trash_with_contact', count(*) from program_trash where snapshot::text like '%@example.test%';
  insert into res select label || ':contact_rows', count(*) from program_contacts where event_id in (x.ev, x.ev_other);
end $$;
grant execute on function pg_temp.probe(text, uuid) to public;
\o /dev/null
set local role authenticated; select set_config('request.jwt.claims', (select json_build_object('sub', owner_a, 'role', 'authenticated')::text from t), true), set_config('request.jwt.claim.sub', (select owner_a::text from t), true); select pg_temp.probe('owner', (select owner_a from t));
select set_config('request.jwt.claims', (select json_build_object('sub', editor_b, 'role', 'authenticated')::text from t), true), set_config('request.jwt.claim.sub', (select editor_b::text from t), true); select pg_temp.probe('editor', (select editor_b from t));
select set_config('request.jwt.claims', (select json_build_object('sub', viewer_c, 'role', 'authenticated')::text from t), true), set_config('request.jwt.claim.sub', (select viewer_c::text from t), true); select pg_temp.probe('viewer', (select viewer_c from t));
select set_config('request.jwt.claims', (select json_build_object('sub', pending_d, 'role', 'authenticated')::text from t), true), set_config('request.jwt.claim.sub', (select pending_d::text from t), true); select pg_temp.probe('pending_editor', (select pending_d from t));
select set_config('request.jwt.claims', (select json_build_object('sub', outsider, 'role', 'authenticated')::text from t), true), set_config('request.jwt.claim.sub', (select outsider::text from t), true); select pg_temp.probe('outsider', (select outsider from t));
select set_config('request.jwt.claims', (select json_build_object('sub', other_owner, 'role', 'authenticated')::text from t), true), set_config('request.jwt.claim.sub', (select other_owner::text from t), true); select pg_temp.probe('other_event_owner', (select other_owner from t));
reset role;
\o
do $$ declare m jsonb := '{"owner":[1,1,0],"editor":[1,1,0],"viewer":[0,0,0],"pending_editor":[0,0,0],"outsider":[0,0,0],"other_event_owner":[1,1,0]}'; k text; got jsonb;
begin
  for k in select jsonb_object_keys(m) loop
    got := jsonb_build_array((select n from res where label = k || ':trash_rows'), (select n from res where label = k || ':trash_with_contact'), (select n from res where label = k || ':contact_rows'));
    if got <> m -> k then raise exception 'role % sees % (trash rows, trash rows with a contact, contact rows); expected %', k, got, m -> k; end if;
  end loop;
end $$;
-- Anonymous: nothing at all (not even permission to try).
do $$ begin
  begin set local role anon; perform 1 from program_trash limit 1; reset role; raise exception 'anon was allowed to read program_trash';
  exception when insufficient_privilege then reset role; end;
end $$;

-- 4. ATOMICITY, failure injected between the steps. A trigger makes one step fail; the whole call must roll back as one.
create function pg_temp_boom_delete() returns trigger language plpgsql as $$ begin if old.name = 'Boom delete' then raise exception 'injected: the delete step fails'; end if; return old; end $$;
create trigger kf05_boom_delete before delete on programs for each row execute function pg_temp_boom_delete();
create function pg_temp_boom_snapshot() returns trigger language plpgsql as $$ begin if new.snapshot->>'name' = 'Boom snapshot' then raise exception 'injected: the snapshot step fails'; end if; return new; end $$;
create trigger kf05_boom_snapshot before insert on program_trash for each row execute function pg_temp_boom_snapshot();
insert into programs (id, sort_order, session_id, name, event_id, presenter_contact) select boom, 5, 'kf05-s-' || ev, 'Boom delete', ev, c_boom from t;
insert into programs (id, sort_order, session_id, name, event_id, presenter_contact) select boom2, 6, 'kf05-s-' || ev, 'Boom snapshot', ev, c_boom from t;
do $$ declare x t%rowtype; failed boolean;
begin select * into x from t;
  -- (a) the snapshot is written first and the DELETE fails: the snapshot must not survive
  failed := false;
  begin perform delete_program_to_trash(x.boom, x.ev, x.owner_a, 'Owner A'); exception when others then failed := true; end;
  if not failed then raise exception 'the injected delete failure did not surface'; end if;
  if not exists (select 1 from programs where id = x.boom) then raise exception 'partial deletion: the cue is gone'; end if;
  if exists (select 1 from program_trash where program_id = x.boom) then raise exception 'orphaned snapshot after a failed delete'; end if;
  if (select presenter_contact from program_contacts where program_id = x.boom) is distinct from x.c_boom then raise exception 'contact lost after a failed delete'; end if;
  -- (b) the SNAPSHOT step fails: nothing is deleted and the contact is still there
  failed := false;
  begin perform delete_program_to_trash(x.boom2, x.ev, x.owner_a, 'Owner A'); exception when others then failed := true; end;
  if not failed then raise exception 'the injected snapshot failure did not surface'; end if;
  if not exists (select 1 from programs where id = x.boom2) then raise exception 'partial deletion after a failed snapshot'; end if;
  if (select presenter_contact from program_contacts where program_id = x.boom2) is distinct from x.c_boom then raise exception 'contact lost after a failed snapshot'; end if;
  if (select sort_order from programs where id = x.p2) <> 1 then raise exception 'a failed delete renumbered other cues'; end if;
end $$;
drop trigger kf05_boom_delete on programs;
drop trigger kf05_boom_snapshot on program_trash;

-- 5. RESTORE through restore_program_from_trash: ONE transaction. The cue, its restricted contact and the snapshot's claim stand or fall together.
-- (a) the normal restore: cue back at the next version, contact back in the restricted table (never on the readable row), snapshot claimed by the restorer and still holding the contact.
do $$ declare x t%rowtype; r jsonb; tid uuid; v int; begin select * into x from t;
  select id into tid from program_trash where program_id = x.p1 and restored_at is null;
  v := (select (snapshot->>'version')::int + 1 from program_trash where id = tid);
  r := restore_program_from_trash(tid, x.ev, x.editor_b);
  if r->>'status' <> 'restored' or r->>'program_id' <> x.p1::text then raise exception 'restore failed: %', r; end if;
  if r::text like '%@example.test%' then raise exception 'the restore answer carries the contact'; end if;
  if (select presenter_contact from program_contacts where program_id = x.p1) is distinct from x.c1 then raise exception 'restore did not bring the contact back'; end if;
  if (select presenter_contact from programs where id = x.p1) is not null then raise exception 'the restored row exposes the contact'; end if;
  if (select version from programs where id = x.p1) <> v then raise exception 'wrong restored version'; end if;
  if (select restored_by from program_trash where id = tid) is distinct from x.editor_b or (select restored_at from program_trash where id = tid) is null then raise exception 'the snapshot was not claimed by the restorer'; end if;
  if (select snapshot->>'presenter_contact' from program_trash where id = tid) is distinct from x.c1 then raise exception 'the snapshot lost its contact on restore'; end if;
  -- (b) repeating the request (a lost acknowledgement): nothing to restore, nothing changes
  if (restore_program_from_trash(tid, x.ev, x.editor_b))->>'status' <> 'not_found' then raise exception 'a repeated restore must say not_found'; end if;
  if (select version from programs where id = x.p1) <> v or (select count(*) from programs where id = x.p1) <> 1 then raise exception 'a repeated restore changed the cue'; end if;
  -- (c) another event's entry cannot be restored through this event
  if (restore_program_from_trash((select id from program_trash where event_id = x.ev_other limit 1), x.ev, x.owner_a))->>'status' <> 'not_found' then raise exception 'cross-event restore must say not_found'; end if;
  if exists (select 1 from programs where event_id = x.ev_other and id = x.po) then raise exception 'the other event was restored into'; end if;
end $$;

-- (d) OCCUPIED ID: a live cue holds the id. Conflict, nothing claimed, the live cue untouched, the snapshot (with its contact) kept.
do $$ declare x t%rowtype; r jsonb; tid uuid; before_v int; begin select * into x from t;
  tid := gen_random_uuid();
  insert into program_trash (id, event_id, program_id, session_id, snapshot, deleted_by, deleted_by_name)
    select tid, x.ev, p.id, p.session_id, to_jsonb(p) || jsonb_build_object('presenter_contact', 'kf05-occupied@example.test'), x.owner_a, 'Owner A' from programs p where p.id = x.p2;
  before_v := (select version from programs where id = x.p2);
  r := restore_program_from_trash(tid, x.ev, x.owner_a);
  if r->>'status' <> 'id_in_use' then raise exception 'an occupied id must be id_in_use, got %', r; end if;
  if (select restored_at from program_trash where id = tid) is not null then raise exception 'a conflict claimed the snapshot'; end if;
  if (select version from programs where id = x.p2) <> before_v or (select count(*) from programs where id = x.p2) <> 1 then raise exception 'the occupied-id conflict changed the live cue'; end if;
  if exists (select 1 from program_contacts where program_id = x.p2 and presenter_contact = 'kf05-occupied@example.test') then raise exception 'the conflict wrote the snapshot contact onto the live cue'; end if;
  if (select snapshot->>'presenter_contact' from program_trash where id = tid) is distinct from 'kf05-occupied@example.test' then raise exception 'the snapshot lost its contact in a conflict'; end if;
end $$;

-- (e) FAILURE WHILE THE CONTACT IS RESTORED. A trigger makes the write into program_contacts fail. The restore must roll back as one: no cue, no contact, the snapshot unclaimed and still holding the contact; and once the fault is gone the same entry restores.
insert into programs (id, sort_order, session_id, name, event_id, presenter_contact) select rb, 40, 'kf05-s-' || ev, 'Boom contact', ev, 'kf05-restore-boom@example.test' from t;
create function pg_temp_boom_contact() returns trigger language plpgsql as $$ begin if new.presenter_contact = 'kf05-restore-boom@example.test' then raise exception 'injected: restoring the contact fails'; end if; return new; end $$;
do $$ declare x t%rowtype; tid uuid; failed boolean := false; begin select * into x from t;
  perform delete_program_to_trash(x.rb, x.ev, x.owner_a, 'Owner A');
  select id into tid from program_trash where program_id = x.rb and restored_at is null;
  create trigger kf05_boom_contact before insert on program_contacts for each row execute function pg_temp_boom_contact();
  begin perform restore_program_from_trash(tid, x.ev, x.owner_a); exception when others then failed := true; end;
  if not failed then raise exception 'the injected contact failure did not surface'; end if;
  if exists (select 1 from programs where id = x.rb) then raise exception 'a cue was left behind after the contact failed'; end if;
  if exists (select 1 from program_contacts where program_id = x.rb) then raise exception 'a contact was left behind'; end if;
  if (select restored_at from program_trash where id = tid) is not null then raise exception 'the snapshot was claimed although the restore failed'; end if;
  if (select snapshot->>'presenter_contact' from program_trash where id = tid) is distinct from 'kf05-restore-boom@example.test' then raise exception 'the snapshot lost its contact'; end if;
  drop trigger kf05_boom_contact on program_contacts;
  if (restore_program_from_trash(tid, x.ev, x.owner_a))->>'status' <> 'restored' then raise exception 'the entry could not be restored once the fault was gone'; end if;
  if (select presenter_contact from program_contacts where program_id = x.rb) is distinct from 'kf05-restore-boom@example.test' then raise exception 'the retried restore did not bring the contact back'; end if;
end $$;

-- (f) FAILURE WHILE THE SNAPSHOT IS MARKED RESTORED (the last step, after the cue and contact were written). Everything written before it must be undone.
insert into programs (id, sort_order, session_id, name, event_id, presenter_contact) select rc, 41, 'kf05-s-' || ev, 'Boom claim', ev, cg1 from t;
create function pg_temp_boom_claim() returns trigger language plpgsql as $$ begin if new.restored_at is not null and old.snapshot->>'name' = 'Boom claim' then raise exception 'injected: marking the snapshot restored fails'; end if; return new; end $$;
do $$ declare x t%rowtype; tid uuid; failed boolean := false; begin select * into x from t;
  perform delete_program_to_trash(x.rc, x.ev, x.owner_a, 'Owner A');
  select id into tid from program_trash where program_id = x.rc and restored_at is null;
  create trigger kf05_boom_claim before update on program_trash for each row execute function pg_temp_boom_claim();
  begin perform restore_program_from_trash(tid, x.ev, x.owner_a); exception when others then failed := true; end;
  if not failed then raise exception 'the injected claim failure did not surface'; end if;
  if exists (select 1 from programs where id = x.rc) then raise exception 'a cue stayed although the snapshot could not be marked restored'; end if;
  if exists (select 1 from program_contacts where program_id = x.rc) then raise exception 'a contact stayed although the restore failed'; end if;
  if (select restored_at from program_trash where id = tid) is not null then raise exception 'the snapshot is claimed'; end if;
  drop trigger kf05_boom_claim on program_trash;
  if (restore_program_from_trash(tid, x.ev, x.owner_a))->>'status' <> 'restored' then raise exception 'not recoverable after the claim failure'; end if;
  if (select presenter_contact from program_contacts where program_id = x.rc) is distinct from x.cg1 then raise exception 'contact missing after the retried restore'; end if;
end $$;

-- (g) Snapshots that cannot be restored are refused without any change: a deleted show, a snapshot without a usable version.
do $$ declare x t%rowtype; r jsonb; tg uuid := gen_random_uuid(); tv uuid := gen_random_uuid(); sid text; begin select * into x from t;
  sid := 'kf05-s-' || x.ev;
  insert into program_trash (id, event_id, program_id, session_id, snapshot) values (tg, x.ev, gen_random_uuid(), 'kf05-no-such-session', jsonb_build_object('id', gen_random_uuid()::text, 'event_id', x.ev, 'session_id', 'kf05-no-such-session', 'name', 'Gone show', 'version', 2, 'sort_order', 1));
  r := restore_program_from_trash(tg, x.ev, x.owner_a);
  if r->>'status' <> 'session_gone' then raise exception 'a deleted show must be session_gone, got %', r; end if;
  insert into program_trash (id, event_id, program_id, session_id, snapshot) values (tv, x.ev, gen_random_uuid(), sid, jsonb_build_object('id', gen_random_uuid()::text, 'event_id', x.ev, 'session_id', sid, 'name', 'No version', 'sort_order', 1));
  r := restore_program_from_trash(tv, x.ev, x.owner_a);
  if r->>'status' <> 'invalid_snapshot' then raise exception 'a snapshot without a version must be invalid_snapshot, got %', r; end if;
  if exists (select 1 from program_trash where id in (tg, tv) and restored_at is not null) or exists (select 1 from programs where name in ('Gone show', 'No version')) then raise exception 'a refused restore changed something'; end if;
end $$;

-- (h) PLACEMENT is explicit. A cue whose section is not where the show now ends goes unsectioned to the end (never a second header under an earlier section); a cue whose section IS the tail section keeps it. Version 0 restores at version 1.
do $$ declare x t%rowtype; r jsonb; t1 uuid := gen_random_uuid(); t2 uuid := gen_random_uuid(); sid text; begin select * into x from t;
  sid := 'kf05-s-' || x.ev;
  insert into program_trash (id, event_id, program_id, session_id, snapshot) values (t1, x.ev, gen_random_uuid(), sid,
    jsonb_build_object('id', gen_random_uuid()::text, 'event_id', x.ev, 'session_id', sid, 'name', 'Old section', 'version', 0, 'sort_order', 1, 'partition_id', gen_random_uuid()::text, 'section_label', 'Gone'));
  r := restore_program_from_trash(t1, x.ev, x.owner_a);
  if r->>'status' <> 'restored' or r->>'placement' <> 'end_of_show' then raise exception 'a section that is not at the tail must give end_of_show, got %', r; end if;
  if (select version from programs where id::text = r->>'program_id') <> 1 then raise exception 'a version-0 cue must restore at version 1'; end if;
  if (select partition_id from programs where id::text = r->>'program_id') is not null then raise exception 'the cue kept a section that is not at the tail'; end if;
  insert into partitions (id, event_id, session_id, label, sort_order) select part, ev, sid, 'Tail section', 99 from t;
  insert into programs (id, sort_order, session_id, name, event_id, partition_id) select tailc, 100, sid, 'Tail cue', ev, part from t;
  insert into program_trash (id, event_id, program_id, session_id, snapshot) values (t2, x.ev, gen_random_uuid(), sid,
    jsonb_build_object('id', gen_random_uuid()::text, 'event_id', x.ev, 'session_id', sid, 'name', 'Tail section member', 'version', 3, 'sort_order', 1, 'partition_id', x.part::text));
  r := restore_program_from_trash(t2, x.ev, x.owner_a);
  if r->>'status' <> 'restored' or r->>'placement' <> 'original_section' then raise exception 'the tail section must be kept, got %', r; end if;
  if (select partition_id from programs where id::text = r->>'program_id') is distinct from x.part then raise exception 'the tail section was not kept'; end if;
  if (select max(sort_order) from programs where session_id = sid) <> (select sort_order from programs where id::text = r->>'program_id') then raise exception 'the restored cue is not last'; end if;
  -- nothing was renumbered: existing cues keep their sort_order
  if (select sort_order from programs where id = x.tailc) <> 100 then raise exception 'a restore renumbered an existing cue'; end if;
end $$;
drop function pg_temp_boom_contact();
drop function pg_temp_boom_claim();

-- 6. Group delete keeps every contact, and the restore path is the same.
insert into programs (id, sort_order, session_id, name, event_id, presenter_contact) select g1, 20, 'kf05-s-' || ev, 'Group one', ev, cg1 from t;
insert into programs (id, sort_order, session_id, name, event_id, presenter_contact) select g2, 21, 'kf05-s-' || ev, 'Group two', ev, cg2 from t;
do $$ declare x t%rowtype; r jsonb; begin select * into x from t;
  r := ops_delete_cues(x.ev, x.owner_a, 'Owner A', jsonb_build_object(x.g1::text, (select version from programs where id = x.g1), x.g2::text, (select version from programs where id = x.g2)));
  if r->>'status' <> 'ok' then raise exception 'group delete refused: %', r; end if;
  if (select snapshot->>'presenter_contact' from program_trash where program_id = x.g1) is distinct from x.cg1 or (select snapshot->>'presenter_contact' from program_trash where program_id = x.g2) is distinct from x.cg2 then raise exception 'a group snapshot lost its contact'; end if;
  if exists (select 1 from program_contacts where program_id in (x.g1, x.g2)) then raise exception 'group delete left contacts behind'; end if;
end $$;

-- 7. Permanent deletion of an event removes its snapshots and contacts, and nothing of another event.
do $$ declare x t%rowtype; begin select * into x from t;
  if (select count(*) from program_trash where event_id = x.ev) = 0 then raise exception 'precondition: the event has snapshots'; end if;
  delete from events where id = x.ev;
  if exists (select 1 from program_trash where event_id = x.ev) then raise exception 'snapshots survived the event'; end if;
  if exists (select 1 from program_contacts where event_id = x.ev) then raise exception 'contacts survived the event'; end if;
  if (select count(*) from program_trash where event_id = x.ev_other and snapshot->>'presenter_contact' = x.c_other) <> 1 then raise exception 'the other event lost its snapshot'; end if;
end $$;

rollback;
\echo KF-05 SQL checks passed
