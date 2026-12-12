-- Regression script for supabase/migrations/20261101090000_show_readiness.sql.
--
-- NOT RUN. It needs an ISOLATED database with the app schema and the planning-foundation and show-readiness migrations applied
-- (never the shared demo/production project). Until someone authorizes such a database, the only checks are the pure model tests
-- (lib/domain/requirements.test.ts), the in-memory route tests and the static assertions in lib/server/readiness-migration.test.ts,
-- which are NOT database proof. One transaction, rolled back. Each block raises on failure.
begin;
do $$
declare
  owner uuid := gen_random_uuid();
  viewer uuid := gen_random_uuid();
  ev uuid;
  req uuid := gen_random_uuid();
  asg uuid := gen_random_uuid();
  a1 uuid := gen_random_uuid();
  asg2 uuid := gen_random_uuid();
  res jsonb;
  per uuid := gen_random_uuid();
  n integer;
begin
  insert into auth.users (id) values (owner), (viewer);
  insert into events (owner_id, name) values (owner, 'show_readiness regression') returning id into ev;
  insert into event_collaborators (event_id, user_id, role, status, accepted_at, invited_email) values (ev, viewer, 'viewer', 'accepted', now(), 'viewer@example.test');

  -- 1. A requirement at event scope has no scope id; a cue-scoped one needs it.
  insert into requirements (id, event_id, kind, scope_level, scope_id, title, criticality) values (req, ev, 'resource', 'event', null, 'Wireless mic', 'critical');
  begin insert into requirements (id, event_id, kind, scope_level, scope_id, title, criticality) values (gen_random_uuid(), ev, 'resource', 'cue', null, 'x', 'critical'); raise exception 'FAIL cue scope without id accepted';
  exception when check_violation then null; end;
  begin insert into requirements (id, event_id, kind, scope_level, scope_id, title, criticality) values (gen_random_uuid(), ev, 'resource', 'event', 'abc', 'x', 'critical'); raise exception 'FAIL event scope with id accepted';
  exception when check_violation then null; end;
  -- a section scope needs an id, and a section requirement is accepted with one (NOT RUN: prepared regression)
  begin insert into requirements (id, event_id, kind, scope_level, scope_id, title, criticality) values (gen_random_uuid(), ev, 'resource', 'section', null, 'x', 'critical'); raise exception 'FAIL section scope without id accepted';
  exception when check_violation then null; end;
  insert into requirements (id, event_id, kind, scope_level, scope_id, title, criticality) values (gen_random_uuid(), ev, 'resource', 'section', gen_random_uuid()::text, 'Section need', 'critical');

  -- 2. An assignment's release must follow its call; acknowledgement needs an issue.
  insert into requirement_assignments (id, event_id, requirement_id, label, mode) values (asg, ev, req, 'Mic 7', 'manual');
  begin update requirement_assignments set call_time = now(), release_time = now() - interval '1 hour' where id = asg; raise exception 'FAIL release before call accepted';
  exception when check_violation then null; end;
  begin update requirement_assignments set acknowledged_version = 1, acknowledged_at = now() where id = asg; raise exception 'FAIL acknowledgement without issue accepted';
  exception when check_violation then null; end;

  -- 3. Statements are append-only: update and delete are refused; a flag or override needs a reason.
  insert into readiness_assertions (id, event_id, requirement_id, stage, outcome, actor_name) values (a1, ev, req, 'tested_ready', 'confirmed', 'Sam');
  begin update readiness_assertions set outcome = 'flagged', note = 'tampered' where id = a1; raise exception 'FAIL assertion update was allowed';
  exception when restrict_violation then null; end;
  begin delete from readiness_assertions where id = a1; raise exception 'FAIL assertion delete was allowed';
  exception when restrict_violation then null; end;
  begin insert into readiness_assertions (id, event_id, requirement_id, stage, outcome, actor_name) values (gen_random_uuid(), ev, req, 'tested_ready', 'flagged', 'Sam'); raise exception 'FAIL flag without reason accepted';
  exception when check_violation then null; end;
  begin insert into readiness_assertions (id, event_id, requirement_id, stage, outcome, actor_name, note) values (gen_random_uuid(), ev, req, 'override', 'override', 'Owen', 'x'); raise exception 'FAIL override with a one-letter reason accepted';
  exception when check_violation then null; end;
  -- A retried statement with the same id is a unique violation (the route reads it back and treats the same payload as a replay).
  begin insert into readiness_assertions (id, event_id, requirement_id, stage, outcome, actor_name) values (a1, ev, req, 'tested_ready', 'confirmed', 'Sam'); raise exception 'FAIL duplicate statement id accepted';
  exception when unique_violation then null; end;
  -- Identity binding: an assignment-bound statement needs an assignment; covers only belongs to a whole-requirement confirmation.
  begin insert into readiness_assertions (id, event_id, requirement_id, stage, outcome, actor_name, assignment_identity) values (gen_random_uuid(), ev, req, 'present', 'confirmed', 'Sam', 'abc'); raise exception 'FAIL identity without an assignment accepted';
  exception when check_violation then null; end;
  begin insert into readiness_assertions (id, event_id, requirement_id, assignment_id, stage, outcome, actor_name, covers) values (gen_random_uuid(), ev, req, asg, 'present', 'confirmed', 'Sam', '{}'::jsonb); raise exception 'FAIL covers on an assignment-bound statement accepted';
  exception when check_violation then null; end;
  begin insert into readiness_assertions (id, event_id, requirement_id, stage, outcome, actor_name, covers) values (gen_random_uuid(), ev, req, 'present', 'confirmed', 'Sam', '[]'::jsonb); raise exception 'FAIL covers that is not an object accepted';
  exception when check_violation then null; end;
  insert into readiness_assertions (id, event_id, requirement_id, stage, outcome, actor_name, covers) values (gen_random_uuid(), ev, req, 'delivered', 'confirmed', 'Sam', jsonb_build_object(asg::text, 'ident'));
  -- Removing an assignment keeps the history (assignment_id becomes null).
  insert into readiness_assertions (id, event_id, requirement_id, assignment_id, stage, outcome, actor_name) values (gen_random_uuid(), ev, req, asg, 'present', 'confirmed', 'Sam');
  delete from requirement_assignments where id = asg;
  select count(*) into n from readiness_assertions where requirement_id = req;
  if n <> 3 then raise exception 'FAIL history lost when an assignment was removed (%)', n; end if;

  -- 4. Contacts live apart from people and are not readable by a viewer.
  insert into people (id, event_id, name) values (per, ev, 'Ana');
  insert into person_contacts (person_id, event_id, phone) values (per, ev, '+1 555 0100');
  set local role authenticated;
  perform set_config('request.jwt.claims', json_build_object('sub', viewer)::text, true);
  select count(*) into n from person_contacts where event_id = ev;
  if n <> 0 then raise exception 'FAIL a viewer can read contacts (%)', n; end if;
  select count(*) into n from people where event_id = ev;
  if n <> 1 then raise exception 'FAIL a viewer cannot read people names (%)', n; end if;
  begin insert into readiness_assertions (id, event_id, requirement_id, stage, outcome, actor_name) values (gen_random_uuid(), ev, req, 'x', 'confirmed', 'v'); raise exception 'FAIL an authenticated member wrote a statement directly';
  exception when insufficient_privilege then null; end;
  reset role;

  -- 5. apply_readiness_assertion: applied; stale requirement / assignment version / roster size / file version refuse; a repeated id is a duplicate.
  res := apply_readiness_assertion(ev, req, (select version from requirements where id = req), '{}'::jsonb, null, null, null,
    jsonb_build_object('id', gen_random_uuid(), 'event_id', ev, 'requirement_id', req, 'stage', 'ready', 'outcome', 'confirmed', 'actor_name', 'Sam', 'at', now()));
  if res->>'status' <> 'applied' then raise exception 'FAIL expected applied, got %', res; end if;
  res := apply_readiness_assertion(ev, req, 999, '{}'::jsonb, null, null, null, jsonb_build_object('id', gen_random_uuid(), 'event_id', ev, 'requirement_id', req, 'stage', 'ready', 'outcome', 'confirmed', 'actor_name', 'Sam'));
  if res->>'status' <> 'conflict' then raise exception 'FAIL stale requirement version accepted: %', res; end if;
  insert into requirement_assignments (id, event_id, requirement_id, label, mode) values (asg2, ev, req, 'Bo', 'manual');
  res := apply_readiness_assertion(ev, req, (select version from requirements where id = req), jsonb_build_object(asg2::text, 1), 0, null, null, jsonb_build_object('id', gen_random_uuid(), 'event_id', ev, 'requirement_id', req, 'stage', 'ready', 'outcome', 'confirmed', 'actor_name', 'Sam'));
  if res->>'status' <> 'conflict' then raise exception 'FAIL roster that grew was accepted: %', res; end if;
  update requirement_assignments set label = 'Replacement', version = version + 1 where id = asg2;
  res := apply_readiness_assertion(ev, req, (select version from requirements where id = req), jsonb_build_object(asg2::text, 1), null, null, null, jsonb_build_object('id', gen_random_uuid(), 'event_id', ev, 'requirement_id', req, 'stage', 'ready', 'outcome', 'confirmed', 'actor_name', 'Sam', 'assignment_id', asg2));
  if res->>'status' <> 'conflict' then raise exception 'FAIL replaced assignment version accepted: %', res; end if;
  n := (select count(*) from readiness_assertions where assignment_id = asg2);
  if n <> 0 then raise exception 'FAIL a refused statement was recorded (%)', n; end if;
  -- The true interleaving (a replacement committing between the route's read and this insert, waiting on the share lock) needs two sessions: manual step.

  -- 6. The new scoped preset is accepted.
  insert into event_member_scopes (event_id, user_id, role_preset, scope_kind, scope_id) values (ev, viewer, 'specialist', 'department', 'audio');
end $$;
rollback;
