-- Settings 08: regression for the Device control lifecycle functions. Single session, ROLLED BACK. Run on an isolated database that has 20261108090000_p2_control_state.sql, 20261120090000_device_control_lifecycle.sql and
-- 20261123090000_device_control_run_fence.sql (R1: the reviewed run is validated inside control_arm) applied. Where `runs`/`plan_issues` do not exist (a minimal schema) the Arm suite is replaced by the fail-closed check (status run_unavailable, nothing written):
--   psql -v ON_ERROR_STOP=1 -f supabase/tests/device_control_lifecycle.sql
-- The two-session lock races live in the QA handoff script (they need two real connections). This file proves the rules, the replay contract and the rights. External execution is OFF: nothing here can send a command.
begin;
do $$
declare
  ev uuid := gen_random_uuid(); ev2 uuid := gen_random_uuid(); owner uuid; r jsonb; r2 jsonb; snap jsonb; ep int; live_before text; live_after text;
  a1 uuid := gen_random_uuid(); a2 uuid := gen_random_uuid(); a3 uuid := gen_random_uuid(); a4 uuid := gen_random_uuid(); a5 uuid := gen_random_uuid(); d1 uuid := gen_random_uuid(); d2 uuid := gen_random_uuid(); d3 uuid := gen_random_uuid();
  p1 uuid := gen_random_uuid(); p2 uuid := gen_random_uuid(); p3 uuid := gen_random_uuid(); pid uuid; ver int;
  has_runs boolean := to_regclass('public.runs') is not null and to_regclass('public.plan_issues') is not null;
  v_show text := 'zz-ctl-' || substr(gen_random_uuid()::text, 1, 8); v_show2 text := 'zz-ctl2-' || substr(gen_random_uuid()::text, 1, 8); v_run text := gen_random_uuid()::text; v_run2 text := gen_random_uuid()::text; v_run_b text := gen_random_uuid()::text;
  i3 uuid := gen_random_uuid(); i4 uuid := gen_random_uuid(); i3b uuid := gen_random_uuid(); a6 uuid := gen_random_uuid(); a7 uuid := gen_random_uuid(); a8 uuid := gen_random_uuid(); a9 uuid := gen_random_uuid(); a10 uuid := gen_random_uuid(); a11 uuid := gen_random_uuid(); a12 uuid := gen_random_uuid();
  ep0 int; n0 int; n_hist int;
  h1 text := repeat('a', 64); h2 text := repeat('b', 64); h3 text := repeat('c', 64);
begin
  select id into owner from auth.users order by created_at limit 1;
  insert into events(id, owner_id, name, event_date, timezone) values (ev, owner, 'ZZ device control sql', '2026-11-20', 'UTC'), (ev2, owner, 'ZZ device control sql other', '2026-11-20', 'UTC');
  if has_runs then
    insert into sessions(id, sheet_name, event_name, day_label, session_label, event_id) values (v_show, 's', 'e', 'Day 1', 'Main', ev), (v_show2, 's', 'e', 'Day 1', 'Second', ev2);
    insert into live_state(event_id, active_session_id) values (ev, v_show), (ev2, v_show2) on conflict (event_id) do update set active_session_id = excluded.active_session_id;
    insert into plan_issues(id, event_id, version_number, snapshot, content_hash, issued_by_user_id) values (i3, ev, 3, '{}', repeat('a', 64), owner), (i4, ev, 4, '{}', repeat('b', 64), owner);
    insert into runs(id, event_id, show_id, kind, state, basis_kind, basis_issue_id, basis_version_number, basis_hash, basis_snapshot) values (v_run::uuid, ev, v_show, 'live', 'running', 'issue', i3, 3, repeat('a', 64), '{}');
  else
    v_show := 'show-1'; v_run := 'run-1';
  end if;
  select coalesce(md5(string_agg(l::text, '' order by l.id)), '') into live_before from live_state l where event_id in (ev, ev2);

  -- a snapshot of an event with nothing: epoch 0, no arming, a database clock
  snap := control_snapshot(ev);
  assert (snap->>'epoch')::int = 0 and (snap->'arming') = 'null'::jsonb and (snap->>'now_ms')::bigint > 1700000000000, 'empty snapshot';

  if has_runs then
  -- Arm: validation rejects, never filters or coerces
  assert control_arm(ev, owner, a1, v_show, v_run, 3, array['next','hold'], 30, 0)->>'status' = 'ok', 'arm ok';
  assert control_arm(ev, owner, a2, v_show, v_run, 3, array[]::text[], 30, 1)->>'status' = 'invalid_commands', 'empty commands';
  assert control_arm(ev, owner, a2, v_show, v_run, 3, array['next','next'], 30, 1)->>'status' = 'invalid_commands', 'duplicate commands';
  assert control_arm(ev, owner, a2, v_show, v_run, 3, array['next','jump'], 30, 1)->>'status' = 'invalid_commands', 'unsupported command';
  assert control_arm(ev, owner, a2, v_show, v_run, 3, array['next', null], 30, 1)->>'status' = 'invalid_commands', 'null command';
  assert control_arm(ev, owner, a2, v_show, v_run, 3, array['next'], 0, 1)->>'status' = 'invalid_minutes', 'zero minutes';
  assert control_arm(ev, owner, a2, v_show, v_run, 3, array['next'], 121, 1)->>'status' = 'invalid_minutes', 'too many minutes';
  assert control_arm(ev, owner, a2, v_show, v_run, 0, array['next'], 30, 1)->>'status' = 'invalid_target', 'version 0';
  assert control_arm(ev, owner, a2, v_show, '  ', 3, array['next'], 30, 1)->>'status' = 'invalid_target', 'blank run';
  assert control_arm(ev, owner, a2, '', v_run, 3, array['next'], 30, 1)->>'status' = 'invalid_target', 'blank show';
  assert (select count(*) from control_armings where event_id = ev) = 1, 'rejections wrote nothing';

  -- canonical row: stored id, event, reviewed target, commands, expiry on the database clock, epoch
  r := control_arm(ev, owner, a3, v_show, v_run, 3, array['start','next'], 30, 1);
  assert r->>'status' = 'ok' and (r->>'epoch')::int = 2, 'second arm at epoch 1 replaces the first';
  assert (r->'arming'->>'event_id')::uuid = ev and r->'arming'->>'run_id' = v_run and (r->'arming'->>'issue_version')::int = 3 and r->'arming'->>'show_id' = v_show, 'row carries the reviewed target';
  assert (r->'arming'->'commands') = '["next","start"]'::jsonb, 'commands stored canonical order';
  assert round(extract(epoch from ((r->'arming'->>'expires_at')::timestamptz - (r->'arming'->>'armed_at')::timestamptz)) / 60) = 30, 'expiry is exactly the minutes asked';
  assert (r->'replaced') = (select to_jsonb(array_agg(id)) from control_armings where event_id = ev and disarm_reason = 'replaced'), 'the replaced intent is named';
  assert (select count(*) from control_armings where event_id = ev and disarmed_at is null) = 1, 'one active intent';
  assert (select id from control_armings where attempt_id = a3) = (r->'arming'->>'id')::uuid, 'the answered id is the stored id';

  -- same attempt: replay for the identical frozen intent, conflict for anything else; no second row
  r2 := control_arm(ev, owner, a3, v_show, v_run, 3, array['next','start'], 30, 1);
  assert r2->>'status' = 'replay' and r2->'arming'->>'id' = r->'arming'->>'id', 'identical intent replays';
  assert control_arm(ev, owner, a3, v_show, v_run, 3, array['next','start'], 31, 1)->>'status' = 'conflict', 'changed minutes conflicts';
  assert control_arm(ev, owner, a3, v_show, 'run-2', 3, array['next','start'], 30, 1)->>'status' = 'conflict', 'changed run conflicts';
  assert control_arm(ev, owner, a3, v_show, v_run, 4, array['next','start'], 30, 1)->>'status' = 'conflict', 'changed version conflicts';
  assert control_arm(ev, owner, a3, v_show, v_run, 3, array['next'], 30, 1)->>'status' = 'conflict', 'changed commands conflicts';
  assert (select count(*) from control_armings where event_id = ev) = 2, 'replays and conflicts added nothing';

  -- a stale epoch is refused with no write
  assert control_arm(ev, owner, a4, v_show, v_run, 3, array['next'], 30, 1)->>'status' = 'stale', 'old epoch is stale';
  assert (select count(*) from control_armings where event_id = ev) = 2, 'stale wrote nothing';

  -- the kill: no baseline, no commands, no run needed; it fences any Arm prepared earlier
  r := control_disarm(ev, owner, d1);
  assert r->>'status' = 'ok' and (r->>'epoch')::int = 3 and jsonb_array_length(r->'disarmed') = 1, 'disarm ok';
  assert (select count(*) from control_armings where event_id = ev and disarmed_at is null) = 0, 'nothing active after disarm';
  assert (select count(*) from control_armings where event_id = ev) = 2, 'history kept: no row deleted';
  assert control_arm(ev, owner, a4, v_show, v_run, 3, array['next'], 30, 2)->>'status' = 'stale', 'an Arm prepared BEFORE the kill (epoch 2) cannot revive the intent';
  assert (select count(*) from control_armings where event_id = ev and disarmed_at is null) = 0, 'still nothing armed';
  r2 := control_disarm(ev, owner, d1);
  assert r2->>'status' = 'replay' and (r2->>'epoch')::int = 3, 'same disarm attempt answers the same';
  assert (select epoch from control_epochs where event_id = ev) = 3, 'a replay does not move the epoch';
  r := control_disarm(ev, owner, d2);
  assert r->>'status' = 'ok' and jsonb_array_length(r->'disarmed') = 0 and (r->>'epoch')::int = 4, 'disarm with nothing armed is still a valid kill and fences';
  -- a deliberate fresh Arm after reading the new epoch proceeds
  r := control_arm(ev, owner, a5, v_show, v_run, 3, array['hold'], 15, 4);
  assert r->>'status' = 'ok' and (r->>'epoch')::int = 5, 'fresh arm at the new epoch';
  assert control_snapshot(ev)->'arming'->>'id' = r->'arming'->>'id' and (control_snapshot(ev)->>'epoch')::int = 5, 'snapshot shows the stored row and epoch';
  assert (select count(*) from control_armings where event_id = ev2) = 0 and (select count(*) from control_epochs where event_id = ev2) = 0, 'another event is untouched';
  else
    -- minimal schema (no runs / plan_issues): Arm fails closed and writes nothing; the kill needs none of it
    assert control_arm(ev, owner, a1, v_show, v_run, 3, array['next'], 30, 0)->>'status' = 'run_unavailable', 'without runs an Arm is refused as run_unavailable';
    assert (select count(*) from control_armings where event_id = ev) = 0 and coalesce((select epoch from control_epochs where event_id = ev), 0) = 0, 'a failed-closed Arm wrote nothing and did not move the epoch';
    assert control_arm(ev, owner, a2, v_show, v_run, 3, array['next','next'], 30, 0)->>'status' = 'invalid_commands', 'input is still validated first';
    r := control_disarm(ev, owner, d1);
    assert r->>'status' = 'ok' and (r->>'epoch')::int = 1 and jsonb_array_length(r->'disarmed') = 0, 'the kill works with no run tables';
    assert control_disarm(ev, owner, d1)->>'status' = 'replay', 'same attempt, same answer';
    assert control_arm(ev, owner, a3, v_show, v_run, 3, array['next'], 30, 0)->>'status' = 'stale' , 'an Arm prepared before the kill is stale even here';
  end if;

  -- records cannot be rewritten; a disarmed record cannot change again
  if has_runs then
  begin update control_armings set expires_at = expires_at + interval '1 hour' where event_id = ev; assert false, 'expiry is write-once'; exception when check_violation then null; end;
  begin update control_armings set commands = array['next'] where event_id = ev; assert false, 'commands are write-once'; exception when check_violation then null; end;
  begin update control_armings set disarmed_at = now() + interval '1 day' where event_id = ev and disarm_reason = 'disarm'; assert false, 'a disarmed record is final'; exception when check_violation then null; end;
  end if;

  -- pairing: names are validated, never truncated; the code is never returned; metadata has no hash
  assert control_pair_create(ev, owner, p1, repeat('X', 61), h1, 10)->>'status' = 'invalid_label', '61 characters is refused, not truncated';
  assert control_pair_create(ev, owner, p1, '   ', h1, 10)->>'status' = 'invalid_label', 'blank label';
  assert control_pair_create(ev, owner, p1, E'bad\nname', h1, 10)->>'status' = 'invalid_label', 'control characters';
  assert control_pair_create(ev, owner, p1, 'Lobby', h1, 0)->>'status' = 'invalid', 'zero minutes';
  r := control_pair_create(ev, owner, p1, '  ' || repeat('Y', 60) || '  ', h1, 10);
  assert r->>'status' = 'ok' and char_length(r->'pairing'->>'label') = 60, 'exactly 60 characters is kept whole';
  assert not (r::text like '%' || h1 || '%'), 'no hash in the answer';
  assert (r->'pairing'->>'event_id')::uuid = ev and (r->'pairing'->>'version')::int = 1, 'canonical metadata';
  assert round(extract(epoch from ((r->'pairing'->>'expires_at')::timestamptz - (r->'pairing'->>'created_at')::timestamptz)) / 60) = 10, 'expiry is exactly the minutes on the database clock';
  pid := (r->'pairing'->>'id')::uuid;
  assert control_pair_create(ev, owner, p1, repeat('Y', 60), h1, 10)->>'status' = 'replay', 'identical request replays';
  assert control_pair_create(ev, owner, p1, 'Other', h1, 10)->>'status' = 'conflict', 'same attempt, different name conflicts';
  assert (select count(*) from control_pairings where event_id = ev) = 1, 'replay and conflict added nothing';
  -- a live code with the same hash is a collision (the caller draws a NEW code); another event's code is never consumed by this one
  assert control_pair_create(ev2, owner, p2, 'Other event', h1, 10)->>'status' = 'code_collision', 'the same live code cannot exist twice';
  assert (select count(*) from control_pairings where event_id = ev2) = 0, 'collision wrote nothing';
  -- redeem: database clock, one use, no credential, only the owning row
  r := control_pair_redeem(h1);
  assert r->>'status' = 'ok' and (r->>'event_id')::uuid = ev and r->>'label' = repeat('Y', 60) and not (r ? 'token') and not (r ? 'credential'), 'redeem consumes this event''s row and issues nothing';
  assert control_pair_redeem(h1)->>'status' = 'invalid', 'a code works once';
  assert control_pair_redeem(h2)->>'status' = 'invalid' and control_pair_redeem('x')->>'status' = 'invalid', 'unknown and malformed are indistinguishable';
  assert control_pair_revoke(ev, pid, 1, owner)->>'status' = 'used', 'a consumed code cannot be revoked';
  -- once consumed the hash slot is free again for history-preserving reuse
  r := control_pair_create(ev2, owner, p2, 'Other event', h1, 10);
  assert r->>'status' = 'ok', 'a used code frees its slot';
  -- revoke is version-fenced and honest
  r := control_pair_create(ev, owner, p3, 'Revoke me', h2, 10); pid := (r->'pairing'->>'id')::uuid; ver := (r->'pairing'->>'version')::int;
  assert control_pair_revoke(ev, pid, ver + 5, owner)->>'status' = 'stale', 'revoke at the wrong version is stale';
  assert control_pair_revoke(ev2, pid, ver, owner)->>'status' = 'not_found', 'another event cannot revoke it';
  r := control_pair_revoke(ev, pid, ver, owner);
  assert r->>'status' = 'ok' and (r->'pairing'->>'revoked_at') is not null and (r->'pairing'->>'version')::int = ver + 1, 'revoked';
  assert control_pair_redeem(h2)->>'status' = 'invalid', 'a revoked code cannot be redeemed';
  assert control_pair_revoke(ev, pid, ver, owner)->>'status' = 'already_revoked', 'repeat is honest';
  -- expiry on the database clock
  r := control_pair_create(ev, owner, gen_random_uuid(), 'Short', h3, 5);
  alter table control_pairings disable trigger control_pairings_guard_trg; -- the guard (rightly) forbids moving expiry; the test ages the row the way the passage of time would
  update control_pairings set expires_at = now() - interval '1 second' where id = (r->'pairing'->>'id')::uuid;
  alter table control_pairings enable trigger control_pairings_guard_trg;
  assert control_pair_redeem(h3)->>'status' = 'invalid', 'an expired code cannot be redeemed';
  assert control_pair_revoke(ev, (r->'pairing'->>'id')::uuid, 1, owner)->>'status' = 'expired', 'an expired code reports expired';
  assert control_pair_create(ev, owner, gen_random_uuid(), 'Reuse hash', h3, 5)->>'status' = 'ok', 'an expired unused code gives up its slot';
  begin update control_pairings set label = 'renamed' where event_id = ev; assert false, 'pairing label is write-once'; exception when check_violation then null; end;
  begin update control_pairings set code_hash = repeat('9', 64) where event_id = ev; assert false, 'pairing hash is write-once'; exception when check_violation then null; end;

  -- no live cue/show state moved
  select coalesce(md5(string_agg(l::text, '' order by l.id)), '') into live_after from live_state l where event_id in (ev, ev2);
  assert live_before = live_after, 'live state is untouched by any control function';

  -- R1 / M1: the reviewed run is validated INSIDE the write. (live state is changed below on purpose, after the untouched check.)
  if has_runs then
    ep0 := (select epoch from control_epochs where event_id = ev); n0 := (select count(*) from control_armings where event_id = ev);
    -- state now: epoch 5, run v_run running on issue version 3, an active intent for version 3.
    -- a fresh request for the reviewed target still works when nothing changed (control)
    r := control_arm(ev, owner, a6, v_show, v_run, 3, array['next'], 20, ep0);
    assert r->>'status' = 'ok' and (r->>'epoch')::int = ep0 + 1, 'unchanged reviewed run: a fresh Arm is accepted';
    ep0 := ep0 + 1; n0 := n0 + 1;
    -- the run's issued basis moves 3 -> 4 (what the reviewer's run-fence script does): a request reviewed at 3 is refused, with no intent, no epoch move and no new row
    update runs set basis_issue_id = i4, basis_version_number = 4 where id = v_run::uuid;
    r := control_arm(ev, owner, a7, v_show, v_run, 3, array['next'], 20, ep0);
    assert r->>'status' = 'stale_run' and (r->'current'->>'issueVersion')::int = 4 and r->'current'->>'runId' = v_run, 'a changed issued version is stale_run and names the current run';
    assert (select epoch from control_epochs where event_id = ev) = ep0 and (select count(*) from control_armings where event_id = ev) = n0, 'stale_run: no intent and no epoch increment';
    assert not exists (select 1 from control_armings where attempt_id = a7), 'stale_run: the attempt left no row';
    -- the target the person would now review (version 4) is accepted by a deliberate fresh request
    r := control_arm(ev, owner, a8, v_show, v_run, 4, array['next'], 20, ep0);
    assert r->>'status' = 'ok' and (r->>'epoch')::int = ep0 + 1 and (r->'arming'->>'issue_version')::int = 4, 'the new reviewed version is accepted';
    ep0 := ep0 + 1; n0 := n0 + 1;
    -- identical replay of an EARLIER attempt after the run changed: returns the stored row, never re-opens a disarmed one, adds nothing
    r := control_arm(ev, owner, a6, v_show, v_run, 3, array['next'], 20, ep0 - 2);
    assert r->>'status' = 'replay' and (r->'arming'->>'issue_version')::int = 3 and r->'arming'->>'disarmed_at' is not null and r->'arming'->>'disarm_reason' = 'replaced', 'replay returns the stored (now replaced) row unchanged';
    assert (select count(*) from control_armings where event_id = ev) = n0 and (select epoch from control_epochs where event_id = ev) = ep0, 'replay changed nothing';
    -- the same BODY as a rejected attempt but a NEW attempt id is a fresh request and is checked again
    assert control_arm(ev, owner, a9, v_show, v_run, 3, array['next'], 20, ep0)->>'status' = 'stale_run', 'a new attempt with an old body is a fresh stale request';
    -- the run ends: nothing running, so no intent
    update runs set state = 'ended', ended_at = now() where id = v_run::uuid;
    r := control_arm(ev, owner, a9, v_show, v_run, 4, array['next'], 20, ep0);
    assert r->>'status' = 'no_run' and (r->'current'->>'runId') is null, 'an ended run is refused as no_run';
    assert (select epoch from control_epochs where event_id = ev) = ep0 and (select count(*) from control_armings where event_id = ev) = n0, 'no_run: nothing written';
    -- a NEW run starts for the same show: the old run id is stale, the new one is accepted
    insert into plan_issues(id, event_id, version_number, snapshot, content_hash, issued_by_user_id) values (i3b, ev, 5, '{}', repeat('c', 64), owner);
    insert into runs(id, event_id, show_id, kind, state, basis_kind, basis_issue_id, basis_version_number, basis_hash, basis_snapshot) values (v_run_b::uuid, ev, v_show, 'live', 'running', 'issue', i3b, 5, repeat('c', 64), '{}');
    r := control_arm(ev, owner, a10, v_show, v_run, 4, array['next'], 20, ep0);
    assert r->>'status' = 'stale_run' and r->'current'->>'runId' = v_run_b and (r->'current'->>'issueVersion')::int = 5, 'a different running run makes the reviewed one stale';
    r := control_arm(ev, owner, a10, v_show, v_run_b, 5, array['next'], 20, ep0);
    assert r->>'status' = 'ok', 'the new run is accepted';
    ep0 := ep0 + 1; n0 := n0 + 1;
    -- a draft-basis run has no issued version: refused
    update runs set state = 'aborted', ended_at = now() where id = v_run_b::uuid;
    insert into runs(id, event_id, show_id, kind, state, basis_kind, basis_hash, basis_snapshot) values (gen_random_uuid(), ev, v_show, 'live', 'running', 'draft', repeat('d', 64), '{}');
    assert control_arm(ev, owner, a11, v_show, v_run_b, 5, array['next'], 20, ep0)->>'status' = 'no_run', 'a draft-basis run cannot be armed';
    -- the active show changed / none active
    update runs set state = 'ended', ended_at = now() where event_id = ev and state = 'running';
    update live_state set active_session_id = null where event_id = ev;
    assert control_arm(ev, owner, a11, v_show, v_run_b, 5, array['next'], 20, ep0)->>'status' = 'no_run', 'no active show: refused';
    -- another event's show and run are never accepted for this event
    insert into plan_issues(id, event_id, version_number, snapshot, content_hash, issued_by_user_id) values (gen_random_uuid(), ev2, 3, '{}', repeat('e', 64), owner);
    insert into runs(id, event_id, show_id, kind, state, basis_kind, basis_issue_id, basis_version_number, basis_hash, basis_snapshot)
      select v_run2::uuid, ev2, v_show2, 'live', 'running', 'issue', id, 3, repeat('e', 64), '{}' from plan_issues where event_id = ev2 limit 1;
    update live_state set active_session_id = v_show where event_id = ev;
    assert control_arm(ev, owner, a12, v_show2, v_run2, 3, array['next'], 20, ep0)->>'status' in ('stale_run', 'no_run'), 'another event''s run is never accepted';
    assert not exists (select 1 from control_armings where attempt_id in (a7, a9, a11, a12)), 'no refused attempt left a row';
    assert (select epoch from control_epochs where event_id = ev) = ep0, 'refusals never moved the epoch';
    assert (select count(*) from control_armings where event_id = ev2) = 0, 'the other event has no intent';
    -- the kill is independent of all of it
    assert control_disarm(ev, owner, gen_random_uuid())->>'status' = 'ok', 'the kill works with no running show';
  end if;
end $$;

-- rights: only the service role reaches the tables or the functions
do $$
declare f text; t text;
begin
  foreach f in array array['control_snapshot(uuid)','control_arm(uuid,uuid,uuid,text,text,integer,text[],integer,integer)','control_disarm(uuid,uuid,uuid)','control_pair_create(uuid,uuid,uuid,text,text,integer)','control_pair_revoke(uuid,uuid,integer,uuid)','control_pair_redeem(text)'] loop
    assert not has_function_privilege('anon', f, 'execute'), 'anon must not execute ' || f;
    assert not has_function_privilege('authenticated', f, 'execute'), 'authenticated must not execute ' || f;
    assert has_function_privilege('service_role', f, 'execute'), 'service_role executes ' || f;
    assert (select prosecdef from pg_proc where oid = f::regprocedure), f || ' is security definer';
    assert (select proconfig::text from pg_proc where oid = f::regprocedure) like '%search_path=public%', f || ' pins search_path';
  end loop;
  foreach t in array array['control_armings','control_receipts','control_pairings','control_epochs','control_disarms'] loop
    assert (select relrowsecurity from pg_class where relname = t), 'RLS stays on for ' || t;
    assert not has_table_privilege('anon', t, 'select') and not has_table_privilege('authenticated', t, 'select'), t || ' is not readable by anon or authenticated';
    assert not has_table_privilege('authenticated', t, 'insert') and not has_table_privilege('authenticated', t, 'update') and not has_table_privilege('authenticated', t, 'delete'), t || ' is not writable by authenticated';
  end loop;
  assert not has_column_privilege('authenticated', 'control_pairings', 'code_hash', 'select') and not has_column_privilege('anon', 'control_pairings', 'code_hash', 'select'), 'hashes are not readable by clients';
end $$;
rollback;
select 'device_control_lifecycle: ALL ASSERTIONS PASSED';
