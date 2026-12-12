-- Settings 12: delete_event_checked / transfer_event_owner_checked on a disposable database. Everything is rolled back.
-- Works on the minimal (hosted-matching) schema and on the full schema; optional features are exercised when installed.
\set ON_ERROR_STOP on
begin;

create temp table t_ids as select gen_random_uuid() owner_a, gen_random_uuid() editor_b, gen_random_uuid() viewer_c, gen_random_uuid() outsider, gen_random_uuid() noemail,
  gen_random_uuid() ev, gen_random_uuid() other_ev, gen_random_uuid() ev2, gen_random_uuid() ev3;
grant select on t_ids to public;
insert into auth.users (id, instance_id, aud, role, email, raw_user_meta_data)
  select u.id, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', u.email, jsonb_build_object('full_name', u.n)
    from t_ids t, lateral (values (t.owner_a, 'zz-dz-owner-'||t.ev||'@example.invalid', 'Owner A'), (t.editor_b, 'zz-dz-editor-'||t.ev||'@example.invalid', 'Editor B'),
      (t.viewer_c, 'zz-dz-viewer-'||t.ev||'@example.invalid', 'Viewer C'), (t.outsider, 'zz-dz-out-'||t.ev||'@example.invalid', 'Outsider'), (t.noemail, null, 'No Email')) u(id, email, n);

insert into events (id, owner_id, name) select ev, owner_a, 'ZZ dz main' from t_ids;
insert into events (id, owner_id, name) select other_ev, outsider, 'ZZ dz other' from t_ids;
insert into events (id, owner_id, name) select ev2, noemail, 'ZZ dz noemail owner' from t_ids;
insert into events (id, owner_id, name) select ev3, owner_a, 'ZZ dz fault' from t_ids;
insert into event_collaborators (event_id, user_id, role, status, invited_email) select ev, editor_b, 'editor', 'accepted', 'b@example.invalid' from t_ids;
insert into event_collaborators (event_id, user_id, role, status, invited_email) select ev, viewer_c, 'viewer', 'pending', 'c@example.invalid' from t_ids;
insert into event_collaborators (event_id, user_id, role, status, invited_email) select ev2, editor_b, 'editor', 'accepted', 'b@example.invalid' from t_ids;
insert into event_collaborators (event_id, user_id, role, status, invited_email) select ev3, editor_b, 'editor', 'accepted', 'b@example.invalid' from t_ids;

-- Dependent rows for the main event and for the unrelated one.
create or replace function pg_temp.fill(p_ev uuid, p_tag text) returns void language plpgsql as $$
declare s text := 'zz-dz-' || p_tag || '-' || left(p_ev::text, 8); room uuid; part uuid := gen_random_uuid(); cue uuid := gen_random_uuid(); req uuid;
begin
  insert into sessions (id, sheet_name, event_name, day_label, session_label, event_id) values (s, 'sheet', 'e', 'Day 1', 'Main', p_ev);
  insert into auditoriums (name, event_id) values ('Hall ' || p_tag, p_ev) returning id into room;
  insert into partitions (id, session_id, label, sort_order, event_id) values (part, s, 'Part', 0, p_ev);
  insert into programs (id, sort_order, session_id, partition_id, name, event_id, auditorium_id) values (cue, 1, s, part, 'Cue one', p_ev, room);
  insert into programs (sort_order, session_id, partition_id, name, event_id) values (2, s, part, 'Cue two', p_ev);
  insert into share_links (token, expires_at, event_id) values ('zz-dz-' || p_tag || '-' || p_ev, now() + interval '1 day', p_ev);
  insert into activity_log (action, event_id) values ('seed', p_ev);
  insert into live_state (event_id, active_session_id, progress_by_session) values (p_ev, s, '{}'::jsonb);
  insert into display_state (event_id) values (p_ev);
  insert into display_registry (id, name, type, event_id) values ('d1', 'Display', 'stage', p_ev);
  insert into display_broadcasts (type, title, message, target, event_id) values ('info', 't', 'm', '{}', p_ev);
  insert into integration_credentials (event_id, label, token_hash) values (p_ev, 'key', md5(p_tag || p_ev::text));
  -- Optional feature tables, including the append-only ones whose triggers must let the event's own cascade through.
  if to_regclass('public.event_member_scopes') is not null then
    insert into event_member_scopes (event_id, user_id, role_preset, scope_kind, scope_id) values (p_ev, gen_random_uuid(), 'caller', 'show', s);
  end if;
  if to_regclass('public.requirements') is not null then
    insert into people (id, event_id, name) values (gen_random_uuid(), p_ev, 'Person');
    insert into media_assets (id, event_id, name, kind) values (gen_random_uuid(), p_ev, 'Slides', 'slides');
    req := gen_random_uuid();
    insert into requirements (id, event_id, kind, scope_level, title, criticality) values (req, p_ev, 'resource', 'event', 'Mic', 'critical');
    insert into requirement_assignments (id, event_id, requirement_id, label, mode) values (gen_random_uuid(), p_ev, req, 'Receiver', 'internal');
    insert into readiness_assertions (id, event_id, requirement_id, stage, outcome, actor_name) values (gen_random_uuid(), p_ev, req, 'tested', 'confirmed', 'A');
  end if;
  if to_regclass('public.object_history') is not null then
    insert into object_history (id, event_id, object_kind, object_id, action, actor_name, summary) values (gen_random_uuid(), p_ev, 'show', p_ev::text, 'seed', 'A', 's');
  end if;
  if to_regclass('public.plan_templates') is not null then
    insert into plan_templates (id, event_id, name, version, snapshot) values (gen_random_uuid(), p_ev, 'T', 1, '{}');
  end if;
  if to_regclass('public.plan_issues') is not null then
    insert into plan_issues (event_id, version_number, snapshot, content_hash, issued_by_user_id) values (p_ev, 1, '{}', repeat('c', 64), gen_random_uuid());
  end if;
  if to_regclass('public.control_epochs') is not null then
    insert into control_epochs (event_id) values (p_ev);
    insert into control_pairings (id, event_id, code_hash, label, expires_at) values (gen_random_uuid(), p_ev, md5(p_ev::text) || md5(p_tag), 'adapter', now() + interval '1 hour');
  end if;
  if to_regclass('public.integration_connectors') is not null then
    insert into integration_connectors (id, event_id, kind, label, config) values (gen_random_uuid(), p_ev, 'feed', 'Feed', '{}');
  end if;
end $$;
select pg_temp.fill(ev, 'main') is null from t_ids;
select pg_temp.fill(other_ev, 'other') is null from t_ids;
select pg_temp.fill(ev3, 'fault') is null from t_ids;

do $$
declare
  t t_ids%rowtype; r jsonb; p jsonb; b text; tb text; s text; n bigint;
  full_schema boolean := to_regclass('public.runs') is not null;
  run_id uuid := gen_random_uuid();
begin
  select * into t from t_ids;
  s := 'zz-dz-main-' || left(t.ev::text, 8);

  -- Preview: owner only; counts come from the database.
  assert event_delete_preview(t.ev, t.editor_b) ->> 'status' = 'not_owner', 'preview editor';
  assert event_delete_preview(t.ev, t.outsider) ->> 'status' = 'not_owner', 'preview outsider';
  assert event_delete_preview(gen_random_uuid(), t.owner_a) ->> 'status' = 'not_found', 'preview unknown';
  p := event_delete_preview(t.ev, t.owner_a);
  assert p ->> 'status' = 'ok' and (p -> 'impact' ->> 'programs')::int = 2 and (p -> 'impact' ->> 'sessions')::int = 1 and (p -> 'impact' ->> 'event_collaborators')::int = 2, 'preview counts ' || p::text;
  b := p ->> 'baseline';

  -- Refusals write nothing.
  assert delete_event_checked(t.ev, t.editor_b, 'ZZ dz main', b) ->> 'status' = 'not_owner';
  assert delete_event_checked(t.ev, t.owner_a, 'zz dz main', b) ->> 'status' = 'name_mismatch';
  assert delete_event_checked(t.ev, t.owner_a, null, b) ->> 'status' = 'name_mismatch';
  assert delete_event_checked(t.ev, t.owner_a, 'ZZ dz main', null) ->> 'status' = 'changed';
  assert delete_event_checked(t.other_ev, t.owner_a, 'ZZ dz main', b) ->> 'status' = 'not_owner', 'wrong event context';
  update events set venue = 'Moved' where id = t.ev;
  assert delete_event_checked(t.ev, t.owner_a, 'ZZ dz main', b) ->> 'status' = 'changed', 'stale preview';
  b := event_delete_preview(t.ev, t.owner_a) ->> 'baseline';

  -- Live show (position within the cue list) blocks; finished (past the last cue) does not.
  update live_state set progress_by_session = jsonb_build_object(s, jsonb_build_object('currentOrder', 2)) where event_id = t.ev;
  r := delete_event_checked(t.ev, t.owner_a, 'ZZ dz main', b);
  assert r ->> 'status' = 'unsafe' and r -> 'blockers' ? 'show_live', 'live blocks ' || r::text;
  update live_state set progress_by_session = jsonb_build_object(s, jsonb_build_object('currentOrder', 3)) where event_id = t.ev;
  assert array_length(event_delete_blockers(t.ev), 1) is null, 'finished does not block';

  if full_schema then
    insert into runs (id, event_id, show_id, kind, basis_kind, basis_hash, basis_snapshot) values (run_id, t.ev, s, 'rehearsal', 'draft', repeat('a', 64), '{}');
    assert delete_event_checked(t.ev, t.owner_a, 'ZZ dz main', b) -> 'blockers' ? 'rehearsal_run';
    update runs set state = 'ended', ended_at = now() where id = run_id;
    insert into runs (id, event_id, show_id, kind, basis_kind, basis_hash, basis_snapshot) values (gen_random_uuid(), t.ev, s, 'live', 'draft', repeat('b', 64), '{}');
    assert delete_event_checked(t.ev, t.owner_a, 'ZZ dz main', b) -> 'blockers' ? 'live_run';
    update runs set state = 'ended', ended_at = now() where event_id = t.ev and state = 'running';
    insert into run_events (event_id, run_id, kind) values (t.ev, run_id, 'note');
    begin delete from run_events where event_id = t.ev; assert false, 'run_events must be append-only'; exception when restrict_violation then null; end;
    -- A show that has runs still cannot be deleted on its own.
    begin delete from sessions where id = s; assert false, 'a show with runs was deleted on its own'; exception when foreign_key_violation or restrict_violation then null; end;
  end if;
  if to_regclass('public.control_armings') is not null then
    execute 'insert into control_armings (id, event_id, run_id, issue_version, commands, armed_by, expires_at) values (gen_random_uuid(), $1, $2, 1, ''{next}'', $3, now() + interval ''10 minutes'')' using t.ev, run_id, t.owner_a;
    assert delete_event_checked(t.ev, t.owner_a, 'ZZ dz main', b) -> 'blockers' ? 'device_armed';
    execute 'update control_armings set disarmed_at = now() where event_id = $1' using t.ev;
  end if;

  assert (select count(*) from events where id = t.ev) = 1 and (select count(*) from programs where event_id = t.ev) = 2, 'nothing written by refusals';

  -- Transfer.
  p := event_transfer_preview(t.ev, t.owner_a);
  assert jsonb_array_length(p -> 'members') = 1 and p -> 'members' -> 0 ->> 'user_id' = t.editor_b::text, 'only accepted members ' || p::text;
  tb := p -> 'members' -> 0 ->> 'baseline';
  assert event_transfer_preview(t.ev, t.editor_b) ->> 'status' = 'not_owner';
  assert transfer_event_owner_checked(t.ev, t.editor_b, t.owner_a, 'ZZ dz main', tb, 'x') ->> 'status' = 'not_owner';
  assert transfer_event_owner_checked(t.ev, t.owner_a, t.owner_a, 'ZZ dz main', tb, 'x') ->> 'status' = 'same';
  assert transfer_event_owner_checked(t.ev, t.owner_a, t.viewer_c, 'ZZ dz main', tb, 'x') ->> 'status' = 'target_not_member', 'pending is not eligible';
  assert transfer_event_owner_checked(t.ev, t.owner_a, t.outsider, 'ZZ dz main', tb, 'x') ->> 'status' = 'target_not_member';
  assert transfer_event_owner_checked(t.ev, t.owner_a, t.editor_b, 'wrong', tb, 'x') ->> 'status' = 'name_mismatch';
  update event_collaborators set role = 'viewer' where event_id = t.ev and user_id = t.editor_b;
  assert transfer_event_owner_checked(t.ev, t.owner_a, t.editor_b, 'ZZ dz main', tb, 'x') ->> 'status' = 'changed', 'role changed since viewed';
  tb := event_transfer_preview(t.ev, t.owner_a) -> 'members' -> 0 ->> 'baseline';
  assert transfer_event_owner_checked(t.ev2, t.noemail, t.editor_b, 'ZZ dz noemail owner', event_transfer_preview(t.ev2, t.noemail) -> 'members' -> 0 ->> 'baseline', 'x') ->> 'status' = 'owner_email_unavailable';
  assert (select owner_id from events where id = t.ev2) = t.noemail and (select count(*) from event_collaborators where event_id = t.ev2) = 1, 'no email: nothing written';
  r := transfer_event_owner_checked(t.ev, t.owner_a, t.editor_b, 'ZZ dz main', tb, 'Owner A');
  assert r ->> 'status' = 'transferred' and r ->> 'owner_id' = t.editor_b::text;
  assert (select owner_id from events where id = t.ev) = t.editor_b;
  assert (select role || status from event_collaborators where event_id = t.ev and user_id = t.owner_a) = 'editoraccepted';
  assert not exists (select 1 from event_collaborators where event_id = t.ev and user_id = t.editor_b);
  assert (select count(*) from activity_log where event_id = t.ev and action = 'ownerTransfer') = 1, 'audit written with the change';
  -- The former owner can no longer delete or transfer.
  assert delete_event_checked(t.ev, t.owner_a, 'ZZ dz main', b) ->> 'status' = 'not_owner';
  assert transfer_event_owner_checked(t.ev, t.owner_a, t.editor_b, 'ZZ dz main', tb, 'x') ->> 'status' = 'not_owner';
  -- The baseline includes the owner, so the pre-transfer preview is stale even for the new owner.
  assert delete_event_checked(t.ev, t.editor_b, 'ZZ dz main', b) ->> 'status' = 'changed';
  b := event_delete_preview(t.ev, t.editor_b) ->> 'baseline';

  -- Delete everything, and only this event.
  r := delete_event_checked(t.ev, t.editor_b, 'ZZ dz main', b);
  assert r ->> 'status' = 'deleted', 'delete ' || r::text;
  assert delete_event_checked(t.ev, t.editor_b, 'ZZ dz main', b) ->> 'status' = 'not_found', 'second request must not claim a deletion';
  for s in select c.conrelid::regclass::text from pg_constraint c where c.contype = 'f' and c.confrelid = 'public.events'::regclass loop
    execute format('select count(*) from %s where event_id = $1', s) into n using t.ev;
    assert n = 0, 'rows left in ' || s;
  end loop;
  assert (select count(*) from programs where event_id = t.other_ev) = 2 and (select count(*) from share_links where event_id = t.other_ev) = 1 and (select count(*) from events where id = t.other_ev) = 1, 'unrelated event untouched';
  raise notice 'delete and transfer assertions ok (% schema)', case when full_schema then 'full' else 'minimal' end;
end $$;

-- A failure in the middle of a deletion or a transfer leaves everything as it was.
create or replace function pg_temp.boom() returns trigger language plpgsql as $$ begin raise exception 'forced fault'; end $$;
create trigger zz_boom_delete before delete on share_links for each row execute function pg_temp.boom();
create trigger zz_boom_audit before insert on activity_log for each row execute function pg_temp.boom();
do $$
declare t t_ids%rowtype; b text; tb text;
begin
  select * into t from t_ids;
  b := event_delete_preview(t.ev3, t.owner_a) ->> 'baseline';
  begin perform delete_event_checked(t.ev3, t.owner_a, 'ZZ dz fault', b); assert false, 'fault expected';
  exception when raise_exception then assert sqlerrm = 'forced fault', sqlerrm; end;
  assert (select count(*) from events where id = t.ev3) = 1 and (select count(*) from programs where event_id = t.ev3) = 2 and (select count(*) from sessions where event_id = t.ev3) = 1, 'delete rolled back';
  tb := event_transfer_preview(t.ev3, t.owner_a) -> 'members' -> 0 ->> 'baseline';
  begin perform transfer_event_owner_checked(t.ev3, t.owner_a, t.editor_b, 'ZZ dz fault', tb, 'x'); assert false, 'fault expected';
  exception when raise_exception then assert sqlerrm = 'forced fault', sqlerrm; end;
  assert (select owner_id from events where id = t.ev3) = t.owner_a and (select count(*) from event_collaborators where event_id = t.ev3 and user_id = t.editor_b) = 1
     and not exists (select 1 from event_collaborators where event_id = t.ev3 and user_id = t.owner_a), 'transfer rolled back';
  raise notice 'forced-fault rollback ok';
end $$;
drop trigger zz_boom_delete on share_links;
drop trigger zz_boom_audit on activity_log;

-- Browser roles cannot call the functions or write the tables directly.
do $$
declare t t_ids%rowtype; n integer; f text;
begin
  select * into t from t_ids;
  foreach f in array array['event_delete_preview(uuid,uuid)', 'delete_event_checked(uuid,uuid,text,text)', 'event_transfer_preview(uuid,uuid)', 'transfer_event_owner_checked(uuid,uuid,uuid,text,text,text)', 'event_delete_blockers(uuid)'] loop
    assert not has_function_privilege('anon', f, 'execute') and not has_function_privilege('authenticated', f, 'execute') and has_function_privilege('service_role', f, 'execute'), 'grants ' || f;
  end loop;
  if to_regprocedure('public.transfer_event_owner(uuid, uuid, uuid)') is not null then
    assert not has_function_privilege('service_role', 'transfer_event_owner(uuid,uuid,uuid)', 'execute'), 'old function still callable';
  end if;
  perform set_config('request.jwt.claims', jsonb_build_object('sub', t.outsider, 'role', 'authenticated')::text, true);
  perform set_config('request.jwt.claim.sub', t.outsider::text, true);
  set local role authenticated;
  assert (select count(*) from events where id = t.other_ev) = 1, 'owner can read own event';
  begin delete from events where id = t.other_ev; get diagnostics n = row_count; assert n = 0, 'direct delete removed a row';
  exception when insufficient_privilege then null; end;
  begin update events set owner_id = t.owner_a where id = t.other_ev; get diagnostics n = row_count; assert n = 0, 'direct owner change';
  exception when insufficient_privilege then null; end;
  reset role;
  assert (select owner_id from events where id = t.other_ev) = t.outsider;
  raise notice 'browser-role denial ok';
end $$;

rollback;
