-- Regression script for supabase/migrations/20261026090000_plan_issues.sql.
--
-- NOT RUN. It needs an ISOLATED database that has the app schema and the
-- migration applied (never the shared demo/production project). Until someone
-- authorizes such a database, the only checks on this migration are the static
-- source assertions in lib/server/plan-issues-migration.test.ts, which are not
-- database proof.
--
-- Everything runs in one transaction and is rolled back. Each block raises on
-- failure; reaching the final notice means every expectation held.
begin;

do $$
declare
  owner uuid := gen_random_uuid();
  issuer uuid := gen_random_uuid();
  ev uuid;
  issue uuid;
  attempt uuid := gen_random_uuid();
begin
  insert into auth.users (id) values (owner), (issuer);
  insert into events (owner_id, name) values (owner, 'plan_issues regression') returning id into ev;
  insert into plan_issues (event_id, version_number, snapshot, content_hash, cue_count, issued_by_user_id, issued_by_name, attempt_id)
  values (ev, 1, '{"schema":1,"sessions":[]}', repeat('a', 64), 0, issuer, 'Issuer', attempt)
  returning id into issue;

  -- 1. Issued content cannot be edited (snapshot, hash, version, label, attribution).
  begin update plan_issues set snapshot = '{}' where id = issue; raise exception 'FAIL snapshot update was allowed';
  exception when restrict_violation then null; end;
  begin update plan_issues set content_hash = repeat('b', 64) where id = issue; raise exception 'FAIL hash update was allowed';
  exception when restrict_violation then null; end;
  begin update plan_issues set version_number = 9 where id = issue; raise exception 'FAIL version update was allowed';
  exception when restrict_violation then null; end;
  begin update plan_issues set issued_by_user_id = owner where id = issue; raise exception 'FAIL attribution update was allowed';
  exception when restrict_violation then null; end;
  begin update plan_issues set issued_by_name = null where id = issue; raise exception 'FAIL name update was allowed';
  exception when restrict_violation then null; end;

  -- 2. Deleting the issuer's account succeeds and the issue is retained, unchanged.
  delete from auth.users where id = issuer;
  perform 1 from plan_issues where id = issue and issued_by_user_id = issuer and issued_by_name = 'Issuer';
  if not found then raise exception 'FAIL issue lost or altered after issuer deletion'; end if;

  -- 3. The same attempt cannot create a second version for the event.
  begin
    insert into plan_issues (event_id, version_number, snapshot, content_hash, issued_by_user_id, attempt_id)
    values (ev, 2, '{}', repeat('c', 64), owner, attempt);
    raise exception 'FAIL duplicate attempt id was allowed';
  exception when unique_violation then null; end;

  -- 4. Deleting the event removes its issues (the owner's deliberate act).
  delete from events where id = ev;
  perform 1 from plan_issues where id = issue;
  if found then raise exception 'FAIL event delete did not cascade'; end if;

  raise notice 'plan_issues regression: all expectations held';
end $$;

rollback;
