-- Regression script for supabase/migrations/20261031090000_cue_note_fence.sql.
--
-- NOT RUN. It needs an ISOLATED database with the app schema and the live-command-receipts + cue-note-fence migrations applied
-- (never the shared demo/production project). Until someone authorizes such a database, the only checks are the in-memory model in
-- lib/server/live-fake-db.ts and the static assertions in lib/server/live-cue-note.test.ts, which are not database proof.
-- One transaction, rolled back. Each block raises on failure. The true concurrent case (a move waiting on the share lock) needs two
-- sessions and is listed at the end as a manual step; this script covers the sequential outcomes.
begin;
do $$
declare
  owner uuid := gen_random_uuid();
  ev uuid;
  sa text := 'cn-a-' || gen_random_uuid()::text;
  sb text := 'cn-b-' || gen_random_uuid()::text;
  cue uuid;
  v integer;
  pv integer;
  res jsonb;
  cmd uuid := gen_random_uuid();
begin
  insert into auth.users (id) values (owner);
  insert into events (owner_id, name) values (owner, 'cue_note_fence regression') returning id into ev;
  insert into sessions (id, event_id, sheet_name, event_name, day_label, session_label, sort_order) values (sa, ev, 'a', 'e', 'Day 1', 'A', 0), (sb, ev, 'b', 'e', 'Day 1', 'B', 1);
  insert into programs (event_id, session_id, sort_order, name) values (ev, sa, 1, 'Cue') returning id, version into cue, pv;
  insert into live_state (event_id, active_session_id) values (ev, sa) on conflict do nothing;
  select version into v from live_state where event_id = ev;

  -- 1. In-scope: the cue is where the caller was authorized and unchanged: applied, version +1, note stored, receipt written.
  res := apply_cue_note(ev, cue, sa, pv, v, jsonb_build_object('notes_overrides', jsonb_build_object(cue::text, 'hello')), cmd, 'u', 'c', 'setNotes', md5('h') || md5('h'));
  if res->>'status' <> 'applied' then raise exception 'FAIL expected applied, got %', res; end if;
  if (select notes_overrides->>(cue::text) from live_state where event_id = ev) <> 'hello' then raise exception 'FAIL note not stored'; end if;
  if not exists (select 1 from live_command_receipts where event_id = ev and command_id = cmd) then raise exception 'FAIL receipt missing'; end if;

  -- 2. Same command again: replayed, nothing more written.
  select version into v from live_state where event_id = ev;
  res := apply_cue_note(ev, cue, sa, pv, v, jsonb_build_object('notes_overrides', '{}'::jsonb), cmd, 'u', 'c', 'setNotes', md5('h') || md5('h'));
  if res->>'status' <> 'replayed' then raise exception 'FAIL expected replayed, got %', res; end if;
  res := apply_cue_note(ev, cue, sa, pv, v, jsonb_build_object('notes_overrides', '{}'::jsonb), cmd, 'other', 'c', 'setNotes', md5('h') || md5('h'));
  if res->>'status' <> 'mismatch' then raise exception 'FAIL expected mismatch, got %', res; end if;

  -- 3. The cue moved to another show after the caller was authorized (version bumped): cue_changed, live state untouched.
  update programs set session_id = sb, version = version + 1 where id = cue;
  select version into v from live_state where event_id = ev;
  res := apply_cue_note(ev, cue, sa, pv, v, jsonb_build_object('notes_overrides', jsonb_build_object(cue::text, 'late')), gen_random_uuid(), 'u', 'c', 'setNotes', md5('h2') || md5('h2'));
  if res->>'status' <> 'cue_changed' then raise exception 'FAIL expected cue_changed after move, got %', res; end if;
  if (select version from live_state where event_id = ev) <> v then raise exception 'FAIL live_state changed after refused note'; end if;
  if (select notes_overrides->>(cue::text) from live_state where event_id = ev) = 'late' then raise exception 'FAIL refused note was stored'; end if;

  -- 4. A stale live version with an unchanged cue: conflict.
  select session_id, version into sa, pv from programs where id = cue;
  res := apply_cue_note(ev, cue, sa, pv, v - 1, jsonb_build_object('notes_overrides', '{}'::jsonb), null, null, null, null, null);
  if res->>'status' <> 'conflict' then raise exception 'FAIL expected conflict, got %', res; end if;

  -- 5. Deleted cue: cue_missing.
  delete from programs where id = cue;
  res := apply_cue_note(ev, cue, sa, pv, v, jsonb_build_object('notes_overrides', '{}'::jsonb), null, null, null, null, null);
  if res->>'status' <> 'cue_missing' then raise exception 'FAIL expected cue_missing, got %', res; end if;

  -- 6. Only service_role may call it.
  if has_function_privilege('anon', 'apply_cue_note(uuid, uuid, text, integer, integer, jsonb, uuid, text, text, text, text)', 'execute')
     or has_function_privilege('authenticated', 'apply_cue_note(uuid, uuid, text, integer, integer, jsonb, uuid, text, text, text, text)', 'execute') then
    raise exception 'FAIL apply_cue_note is callable by anon/authenticated';
  end if;
end $$;
rollback;
-- Manual two-session step (not scripted): session 1 begins apply_cue_note and pauses after the share lock (e.g. pg_sleep inside a copy of the function);
-- session 2 runs "update programs set session_id = ... where id = <cue>" and must WAIT until session 1 commits, then session 1's note lands while the cue
-- was still in the authorized show; a second apply with the old expected show/version must return cue_changed.
