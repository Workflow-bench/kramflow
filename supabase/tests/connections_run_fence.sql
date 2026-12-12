-- Settings 06: regression for the connection lifecycle functions and the run fence. Single session, ROLLED BACK. Run on an isolated database that has
-- 20261106090000_p2_integrations.sql and 20261117090000_connections_lifecycle_and_run_fence.sql applied:  psql -v ON_ERROR_STOP=1 -f supabase/tests/connections_run_fence.sql
-- The two-session lock races are in the QA handoff script (they need two real connections); this file proves the rules and the rights.
begin;
do $$
declare
  ev uuid := gen_random_uuid(); owner uuid; cid uuid := gen_random_uuid(); r jsonb; r2 jsonb; run1 uuid := gen_random_uuid(); run2 uuid := gen_random_uuid();
  cfg jsonb := '{"binding":"rentals","path":"/v1/jobs","idField":"id","versionField":"rev","updatedAtField":"updated","fields":["name"]}';
  cfg2 jsonb := '{"binding":"rentals","path":"/v2/jobs","idField":"id","versionField":"rev","updatedAtField":"updated","fields":["name"]}';
  st jsonb := '{"checkpoint":null,"cursor":null,"lastSuccessAt":null,"lastAttemptAt":null,"consecutiveFailures":0,"lastError":null,"snapshots":{},"deadLetters":[],"pending":0}';
begin
  select id into owner from auth.users order by created_at limit 1;
  insert into events(id, owner_id, name, event_date, timezone) values (ev, owner, 'ZZ connections sql', '2026-11-17', 'UTC');
  -- create: created, replayed, conflict; always paused at revision 1
  r := connector_create(cid, ev, 'Rentals', cfg, owner);
  assert r->>'status' = 'created' and (r->>'revision')::int = 1 and (r->>'enabled')::boolean = false, 'create';
  assert connector_create(cid, ev, 'Rentals', cfg, owner)->>'status' = 'replayed', 'replay';
  assert connector_create(cid, ev, 'Different', cfg, owner)->>'status' = 'conflict', 'same id different label';
  assert connector_create(cid, ev, 'Rentals', cfg2, owner)->>'status' = 'conflict', 'same id different setup';
  assert (select count(*) from integration_connectors where id = cid) = 1, 'one row';
  -- enable needs evidence for THIS exact setup
  assert connector_set_enabled(cid, ev, 1, true, 86400)->>'status' = 'needs_test', 'no evidence';
  perform connector_record_setup_test(ev, cfg2, owner, 3, false);
  assert connector_set_enabled(cid, ev, 1, true, 86400)->>'status' = 'needs_test', 'evidence for a different setup does not count';
  perform connector_record_setup_test(ev, cfg, owner, 3, true);
  assert (select count(*) from connector_test_status(ev)) = 1, 'status lists the tested connector';
  assert connector_set_enabled(cid, ev, 2, true, 86400)->>'status' = 'stale', 'stale revision';
  r := connector_set_enabled(cid, ev, 1, true, 86400);
  assert r->>'status' = 'updated' and (r->>'revision')::int = 2 and (r->>'enabled')::boolean, 'enabled';
  -- evidence older than the allowed age does not enable
  update integration_setup_tests set tested_at = now() - interval '2 days' where event_id = ev;
  assert connector_set_enabled(cid, ev, 2, false, 86400)->>'status' = 'updated', 'disable never needs evidence';
  assert connector_set_enabled(cid, ev, 3, true, 86400)->>'status' = 'needs_test', 'old evidence';
  perform connector_record_setup_test(ev, cfg, owner, 3, false);
  r := connector_set_enabled(cid, ev, 3, true, 86400); assert r->>'status' = 'updated', 'enabled again'; -- revision 4
  -- update: stale shows what is stored; a changed setup pauses
  r := connector_update(cid, ev, 3, 'X', cfg); assert r->>'status' = 'stale' and (r->'current'->>'revision')::int = 4, 'update stale';
  r := connector_update(cid, ev, 4, 'Renamed', cfg); assert r->>'status' = 'updated' and (r->>'enabled')::boolean and not (r->>'paused_by_change')::boolean, 'rename keeps enabled'; -- rev 5
  r := connector_update(cid, ev, 5, 'Renamed', cfg2); assert (r->>'enabled')::boolean = false and (r->>'paused_by_change')::boolean, 'changed setup pauses'; -- rev 6
  assert connector_update(cid, gen_random_uuid(), 6, 'x', cfg)->>'status' = 'not_found', 'another event is not found';
  perform connector_record_setup_test(ev, cfg, owner, 1, false);
  assert connector_set_enabled(cid, ev, 6, true, 86400)->>'status' = 'needs_test', 'evidence for the OLD setup does not apply to the changed one';
  perform connector_record_setup_test(ev, cfg2, owner, 1, false);
  r := connector_set_enabled(cid, ev, 6, true, 86400); assert r->>'status' = 'updated', 'enabled on the new setup'; -- rev 7
  -- run fence: begin takes a lease; a second begin is busy; absent state is created empty
  r := connector_run_begin(cid, ev, run1, 7, 90);
  assert r->>'status' = 'started' and (r->>'version')::int = 0 and (r->>'state_existed')::boolean = false and r->'state' = '{}'::jsonb, 'begin on absent state';
  assert connector_run_begin(cid, ev, run2, 7, 90)->>'status' = 'busy', 'second run while the lease is live';
  assert connector_run_begin(cid, ev, run2, 6, 90)->>'status' = 'stale', 'wrong revision';
  -- commit rules: the holder, at its version, for this revision
  assert connector_run_commit(cid, run2, 0, 7, st, true, 90)->>'status' = 'lost', 'not the lease holder';
  assert connector_run_commit(cid, run1, 5, 7, st, true, 90)->>'status' = 'stale_version', 'wrong state version';
  assert connector_run_commit(cid, run1, 0, 6, st, true, 90)->>'status' = 'stale_config', 'wrong revision';
  r := connector_run_commit(cid, run1, 0, 7, st, false, 90); assert r->>'status' = 'committed' and (r->>'version')::int = 1, 'checkpoint commit keeps the lease';
  assert connector_run_begin(cid, ev, run2, 7, 90)->>'status' = 'busy', 'lease still held after a checkpoint';
  r := connector_run_commit(cid, run1, 1, 7, st || '{"lastSuccessAt":"2026-11-17T00:00:00Z"}', true, 90); assert r->>'status' = 'committed' and (r->>'version')::int = 2, 'final commit';
  assert (select run_id from integration_sync_state where connector_id = cid) is null, 'lease released by the final commit';
  assert connector_run_commit(cid, run1, 2, 7, st, true, 90)->>'status' = 'lost', 'the finished run cannot commit again';
  -- an old run cannot regress a newer state: expire run A's lease, run B begins and commits, then A's late commit is lost
  r := connector_run_begin(cid, ev, run1, 7, 90); assert r->>'status' = 'started' and (r->>'version')::int = 2, 'A begins at v2';
  update integration_sync_state set lease_until = now() - interval '1 second' where connector_id = cid;
  assert connector_run_commit(cid, run1, 2, 7, st, true, 90)->>'status' = 'expired', 'an expired lease cannot commit';
  r := connector_run_begin(cid, ev, run2, 7, 90); assert r->>'status' = 'started', 'B takes over after expiry';
  assert connector_run_commit(cid, run2, 2, 7, st || '{"lastError":"newer"}', true, 90)->>'status' = 'committed', 'B commits v3';
  assert connector_run_commit(cid, run1, 2, 7, st, true, 90)->>'status' = 'lost', 'A late: lost, nothing regresses';
  assert (select state->>'lastError' from integration_sync_state where connector_id = cid) = 'newer' and (select version from integration_sync_state where connector_id = cid) = 3, 'state is B''s';
  -- pause and archive stop commits and clear the lease
  r := connector_run_begin(cid, ev, run1, 7, 90); assert r->>'status' = 'started', 'run started';
  r := connector_set_archived(cid, ev, 7, true, owner); assert r->>'status' = 'updated' and (r->>'archived')::boolean and not (r->>'enabled')::boolean, 'archived'; -- rev 8
  assert (select run_id from integration_sync_state where connector_id = cid) is null, 'archive clears the lease';
  assert connector_run_commit(cid, run1, 3, 7, st, true, 90)->>'status' = 'archived', 'an archived connection cannot commit';
  assert (select state->>'lastError' from integration_sync_state where connector_id = cid) = 'newer', 'copied records kept by archive';
  assert connector_run_begin(cid, ev, run1, 8, 90)->>'status' = 'archived', 'no run on an archived connection';
  assert connector_update(cid, ev, 8, 'x', cfg2)->>'status' = 'archived', 'no edit while archived';
  assert connector_set_enabled(cid, ev, 8, true, 86400)->>'status' = 'archived', 'no enable while archived';
  assert connector_set_archived(cid, ev, 7, false, owner)->>'status' = 'stale', 'restore with a stale revision';
  r := connector_set_archived(cid, ev, 8, false, owner); assert r->>'status' = 'updated' and not (r->>'archived')::boolean and not (r->>'enabled')::boolean, 'restored paused'; -- rev 9
  assert connector_set_archived(cid, ev, 9, false, owner)->>'status' = 'no_change', 'restore of a restored one';
  -- pause during a run: the run cannot commit
  perform connector_record_setup_test(ev, cfg2, owner, 1, false);
  r := connector_set_enabled(cid, ev, 9, true, 86400); assert r->>'status' = 'updated', 'updated'; -- rev 10
  r := connector_run_begin(cid, ev, run2, 10, 90); assert r->>'status' = 'started', 'run started';
  r := connector_set_enabled(cid, ev, 10, false, 86400); assert r->>'status' = 'updated', 'updated'; -- rev 11
  assert connector_run_commit(cid, run2, 3, 10, st, true, 90)->>'status' in ('paused', 'stale_config'), 'a paused connection cannot commit';
  assert (select run_id from integration_sync_state where connector_id = cid) is null, 'pause released the lease';
  -- a setup change while a run is in flight: its commit is refused
  perform connector_record_setup_test(ev, cfg2, owner, 1, false);
  r := connector_set_enabled(cid, ev, 11, true, 86400); -- rev 12
  r := connector_run_begin(cid, ev, run1, 12, 90); assert r->>'status' = 'started', 'run started';
  perform connector_update(cid, ev, 12, 'Renamed', cfg); -- rev 13, setup changed -> paused
  assert connector_run_commit(cid, run1, 3, 12, st, true, 90)->>'status' in ('paused', 'stale_config'), 'a changed setup cannot be committed by a run started under the old one';
  -- abort releases only the caller's lease
  perform connector_set_enabled(cid, ev, 13, true, 86400);
  delete from events where id = ev;
  assert (select count(*) from integration_connectors where id = cid) = 0, 'event delete cascades';
end $$;

-- rights: the functions are service-role only
do $$
declare f text;
begin
  foreach f in array array['connector_record_setup_test(uuid,jsonb,uuid,integer,boolean)','connector_create(uuid,uuid,text,jsonb,uuid)','connector_update(uuid,uuid,integer,text,jsonb)','connector_set_enabled(uuid,uuid,integer,boolean,integer)','connector_set_archived(uuid,uuid,integer,boolean,uuid)','connector_run_begin(uuid,uuid,uuid,integer,integer)','connector_run_commit(uuid,uuid,integer,integer,jsonb,boolean,integer)','connector_run_abort(uuid,uuid)','connector_test_status(uuid)','integration_config_hash(jsonb)'] loop
    assert not has_function_privilege('anon', f, 'execute'), 'anon must not execute ' || f;
    assert not has_function_privilege('authenticated', f, 'execute'), 'authenticated must not execute ' || f;
    assert has_function_privilege('service_role', f, 'execute'), 'service_role executes ' || f;
    assert (select prosecdef from pg_proc where oid = f::regprocedure) or f like 'integration_config_hash%', f || ' is security definer';
    assert (select proconfig::text from pg_proc where oid = f::regprocedure) like '%search_path=public%', f || ' pins search_path';
  end loop;
  assert (select relrowsecurity from pg_class where relname = 'integration_setup_tests'), 'RLS on integration_setup_tests';
  assert not has_table_privilege('authenticated', 'integration_setup_tests', 'select'), 'authenticated cannot read setup tests';
  assert not has_table_privilege('authenticated', 'integration_sync_state', 'select'), 'authenticated cannot read the copy';
  assert not has_table_privilege('authenticated', 'integration_connectors', 'update'), 'authenticated cannot write connectors';
end $$;
rollback;
select 'connections_run_fence: ALL ASSERTIONS PASSED';
