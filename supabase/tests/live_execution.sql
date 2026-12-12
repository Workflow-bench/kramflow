-- Regression script for supabase/migrations/20261030090000_live_execution.sql.
--
-- NOT RUN. It needs an ISOLATED database with the app schema and BOTH planning-foundation and live-execution migrations applied
-- (never the shared demo/production project). Until someone authorizes such a database, the only checks on this migration are
-- the static source assertions in lib/server/live-execution-migration.test.ts, which are not database proof; the route tests use
-- in-memory fakes. One transaction, rolled back. Each block raises on failure.
begin;
do $$
declare
  owner uuid := gen_random_uuid();
  viewer uuid := gen_random_uuid();
  ev uuid;
  sess text := 'le-' || gen_random_uuid()::text;
  e1 uuid;
  occ uuid := gen_random_uuid();
  n integer;
begin
  insert into auth.users (id) values (owner), (viewer);
  insert into events (owner_id, name) values (owner, 'live_execution regression') returning id into ev;
  insert into event_collaborators (event_id, user_id, role, status, accepted_at, invited_email) values (ev, viewer, 'viewer', 'accepted', now(), 'zz-viewer@example.invalid');
  insert into sessions (id, event_id, sheet_name, event_name, day_label, session_label, sort_order) values (sess, ev, 's', 'e', 'Day 1', 'A', 0);

  -- 1. Append-only: an update and a delete are both refused.
  insert into run_events (event_id, kind, action, occurrence_id) values (ev, 'arrival', 'next', occ) returning id into e1;
  begin update run_events set reason = 'tampered' where id = e1; raise exception 'FAIL run_events update was allowed';
  exception when restrict_violation then null; end;
  begin delete from run_events where id = e1; raise exception 'FAIL run_events delete was allowed';
  exception when restrict_violation then null; end;

  -- 2. A correction points at the record it corrects and leaves it in place.
  insert into run_events (event_id, kind, corrects_event_id, reason, detail) values (ev, 'correction', e1, 'Wrong time captured', '{"type":"log-correction","field":"actualStart"}');
  select count(*) into n from run_events where event_id = ev;
  if n <> 2 then raise exception 'FAIL expected the original and its correction, found %', n; end if;
  begin insert into run_events (event_id, kind, corrects_event_id) values (ev, 'correction', gen_random_uuid()); raise exception 'FAIL a correction of a record that does not exist was allowed';
  exception when foreign_key_violation then null; end;

  -- 3. The same command id cannot log the same fact twice (a retried delivery).
  declare cmd uuid := gen_random_uuid(); begin
    insert into run_events (event_id, kind, command_id) values (ev, 'command', cmd);
    begin insert into run_events (event_id, kind, command_id) values (ev, 'command', cmd); raise exception 'FAIL a duplicate command record was allowed';
    exception when unique_violation then null; end;
  end;

  -- 4. Members read it, outsiders do not, and the browser role cannot write.
  perform set_config('request.jwt.claims', json_build_object('sub', viewer, 'role', 'authenticated')::text, true);
  set local role authenticated;
  select count(*) into n from run_events where event_id = ev;
  if n < 3 then raise exception 'FAIL a member cannot read the log (% rows)', n; end if;
  begin insert into run_events (event_id, kind) values (ev, 'note'); raise exception 'FAIL browser role could write the log';
  exception when insufficient_privilege then null; end;
  reset role;

  -- 5. The outbox is closed to browser roles and deduplicates.
  insert into outbox (event_id, kind, payload, dedupe_key) values (ev, 'email', '{}', 'k1');
  begin insert into outbox (event_id, kind, payload, dedupe_key) values (ev, 'email', '{}', 'k1'); raise exception 'FAIL outbox duplicate key allowed';
  exception when unique_violation then null; end;
  perform set_config('request.jwt.claims', json_build_object('sub', viewer, 'role', 'authenticated')::text, true);
  set local role authenticated;
  begin perform 1 from outbox limit 1; raise exception 'FAIL browser role can read the outbox';
  exception when insufficient_privilege then null; end;
  reset role;

  -- 6. Deleting the whole event still works and takes its log with it (the append-only rule is about rows, not about the event).
  delete from events where id = ev;
  select count(*) into n from run_events where event_id = ev;
  if n <> 0 then raise exception 'FAIL deleting the event left % log rows', n; end if;

  raise notice 'live_execution: all expectations held';
end;
$$;
rollback;
