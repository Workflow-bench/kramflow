-- Regression script for supabase/migrations/20261028090000_live_command_receipts.sql.
--
-- NOT RUN. It needs an ISOLATED database that has the app schema and the
-- migration applied (never the shared demo/production project). Until someone
-- authorizes such a database, the only checks on this migration are the static
-- source assertions in lib/server/live-command-receipts.test.ts, which are not
-- database proof. Concurrency (two simultaneous copies of one command) is NOT
-- exercised by this single-session script: it needs two connections, e.g. two
-- psql sessions each running the same apply_live_command call inside a
-- transaction while the other waits on the advisory lock.
--
-- One transaction, rolled back. Each block raises on failure; reaching the final
-- notice means every expectation held.
begin;

do $$
declare
  owner uuid := gen_random_uuid();
  ev uuid;
  cmd uuid := gen_random_uuid();
  other uuid := gen_random_uuid();
  v0 integer;
  res jsonb;
begin
  insert into auth.users (id) values (owner);
  insert into events (owner_id, name) values (owner, 'live_command_receipts regression') returning id into ev;
  insert into live_state (event_id) values (ev) on conflict do nothing;
  select version into v0 from live_state where event_id = ev;

  -- 1. Applying records ONE receipt and advances the version by exactly one.
  res := apply_live_command(ev, cmd, 'user-a', 'op-aaaa', 'next', repeat('a', 64), v0, '{"paused_at": null, "progress_by_session": {"s1": {"currentOrder": 2, "startedAt": null}}}');
  if res->>'status' <> 'applied' then raise exception 'FAIL first apply was %', res; end if;
  if (res->>'version')::int <> v0 + 1 then raise exception 'FAIL version did not advance by one: %', res; end if;
  if (select count(*) from live_command_receipts where event_id = ev) <> 1 then raise exception 'FAIL expected one receipt'; end if;

  -- 2. The SAME command again (same actor, device, action, payload) is a replay: no second advance, no second receipt.
  res := apply_live_command(ev, cmd, 'user-a', 'op-aaaa', 'next', repeat('a', 64), v0, '{"progress_by_session": {"s1": {"currentOrder": 3, "startedAt": null}}}');
  if res->>'status' <> 'replayed' then raise exception 'FAIL duplicate was %', res; end if;
  if (select version from live_state where event_id = ev) <> v0 + 1 then raise exception 'FAIL replay advanced the show'; end if;
  if (select count(*) from live_command_receipts where event_id = ev) <> 1 then raise exception 'FAIL replay wrote a second receipt'; end if;

  -- 3. The same id for a different actor, device, action or payload is refused, never treated as success.
  if apply_live_command(ev, cmd, 'user-b', 'op-aaaa', 'next', repeat('a', 64), v0 + 1, '{}')->>'status' <> 'mismatch' then raise exception 'FAIL other actor accepted'; end if;
  if apply_live_command(ev, cmd, 'user-a', 'op-bbbb', 'next', repeat('a', 64), v0 + 1, '{}')->>'status' <> 'mismatch' then raise exception 'FAIL other device accepted'; end if;
  if apply_live_command(ev, cmd, 'user-a', 'op-aaaa', 'previous', repeat('a', 64), v0 + 1, '{}')->>'status' <> 'mismatch' then raise exception 'FAIL other action accepted'; end if;
  if apply_live_command(ev, cmd, 'user-a', 'op-aaaa', 'next', repeat('b', 64), v0 + 1, '{}')->>'status' <> 'mismatch' then raise exception 'FAIL other payload accepted'; end if;

  -- 4. A stale base version is a conflict and leaves NO receipt, so the same id can be sent again.
  res := apply_live_command(ev, other, 'user-a', 'op-aaaa', 'next', repeat('c', 64), v0, '{"paused_at": null}');
  if res->>'status' <> 'conflict' then raise exception 'FAIL stale version was %', res; end if;
  if exists (select 1 from live_command_receipts where command_id = other) then raise exception 'FAIL conflict left a receipt'; end if;
  res := apply_live_command(ev, other, 'user-a', 'op-aaaa', 'next', repeat('c', 64), v0 + 1, '{"paused_at": null}');
  if res->>'status' <> 'applied' then raise exception 'FAIL retry after conflict was %', res; end if;

  -- 5. Only keys present in the patch are written; an absent key keeps its value, a JSON null clears it.
  update live_state set controller_id = 'op-aaaa', controller_claimed_at = now() where event_id = ev;
  res := apply_live_command(ev, gen_random_uuid(), 'user-a', 'op-aaaa', 'releaseControl', repeat('d', 64), (select version from live_state where event_id = ev), '{"controller_id": null}');
  if (select controller_id from live_state where event_id = ev) is not null then raise exception 'FAIL controller_id was not cleared'; end if;
  if (select controller_claimed_at from live_state where event_id = ev) is null then raise exception 'FAIL an absent key was changed'; end if;

  -- 6. The receipts table and the function are not reachable by browser roles.
  if has_table_privilege('authenticated', 'live_command_receipts', 'select') then raise exception 'FAIL authenticated can read receipts'; end if;
  if has_function_privilege('authenticated', 'apply_live_command(uuid,uuid,text,text,text,text,integer,jsonb)', 'execute') then raise exception 'FAIL authenticated can run apply_live_command'; end if;
  if has_function_privilege('anon', 'apply_live_command(uuid,uuid,text,text,text,text,integer,jsonb)', 'execute') then raise exception 'FAIL anon can run apply_live_command'; end if;

  raise notice 'live_command_receipts regression: all expectations held';
end;
$$;

rollback;
