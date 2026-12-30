-- KF-11 on a disposable database: a finished session stays finished when cues are added to it. Run by CI against the isolated local stack only. Everything is rolled back; fails loudly on the first broken expectation.
\set ON_ERROR_STOP on
begin;

create temp table t as select gen_random_uuid() owner_a, gen_random_uuid() ev, gen_random_uuid() ev_other;
grant select on t to public;

insert into auth.users (id, instance_id, aud, role, email)
  select u.id, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', u.id || '@example.invalid' from t, lateral (values (owner_a)) u(id);
insert into events (id, owner_id, name) select ev, owner_a, 'KF11 main' from t;
insert into events (id, owner_id, name) select ev_other, owner_a, 'KF11 other' from t;
insert into sessions (id, sheet_name, event_name, day_label, session_label, event_id) select 'kf11-a-' || ev, 's', 'e', 'Day 1', 'A', ev from t;
insert into sessions (id, sheet_name, event_name, day_label, session_label, event_id) select 'kf11-b-' || ev, 's', 'e', 'Day 1', 'B', ev from t;
insert into sessions (id, sheet_name, event_name, day_label, session_label, event_id) select 'kf11-o-' || ev_other, 's', 'e', 'Day 1', 'O', ev_other from t;
insert into programs (id, sort_order, session_id, name, event_id) select gen_random_uuid(), n, 'kf11-a-' || ev, 'A cue ' || n, ev from t, generate_series(1, 3) n;
insert into programs (id, sort_order, session_id, name, event_id) select gen_random_uuid(), n, 'kf11-b-' || ev, 'B cue ' || n, ev from t, generate_series(1, 3) n;
insert into programs (id, sort_order, session_id, name, event_id) select gen_random_uuid(), n, 'kf11-o-' || ev_other, 'O cue ' || n, ev_other from t, generate_series(1, 3) n;

-- live_state: session A finished (position 4 of 3), session B running on its last cue (3 of 3). The other event is finished too.
delete from live_state where event_id in (select ev from t union select ev_other from t);
insert into live_state (event_id, active_session_id, progress_by_session)
  select ev, 'kf11-a-' || ev, jsonb_build_object('kf11-a-' || ev, jsonb_build_object('currentOrder', 4, 'startedAt', null), 'kf11-b-' || ev, jsonb_build_object('currentOrder', 3, 'startedAt', '2026-01-01T00:00:00Z')) from t;
insert into live_state (event_id, active_session_id, progress_by_session)
  select ev_other, 'kf11-o-' || ev_other, jsonb_build_object('kf11-o-' || ev_other, jsonb_build_object('currentOrder', 4, 'startedAt', null)) from t;

create or replace function pos(p_event uuid, p_session text) returns integer language sql stable as
  $$ select (progress_by_session -> p_session ->> 'currentOrder')::integer from live_state where event_id = p_event $$;
create or replace function ver(p_event uuid) returns integer language sql stable as $$ select version from live_state where event_id = p_event $$;

-- 1. One cue added to the finished session: the position moves to count + 1 (5 of 4), still finished; the version moves; Previous would land on the last cue.
do $$ declare x t%rowtype; v0 integer; begin select * into x from t; v0 := ver(x.ev);
  insert into programs (id, sort_order, session_id, name, event_id) values (gen_random_uuid(), 4, 'kf11-a-' || x.ev, 'A cue 4', x.ev);
  if pos(x.ev, 'kf11-a-' || x.ev) <> 5 then raise exception 'finished position after one added cue is %, expected 5', pos(x.ev, 'kf11-a-' || x.ev); end if;
  if ver(x.ev) <> v0 + 1 then raise exception 'version did not move by one (% -> %)', v0, ver(x.ev); end if;
  if pos(x.ev, 'kf11-a-' || x.ev) - 1 <> (select count(*) from programs where event_id = x.ev and session_id = 'kf11-a-' || x.ev) then raise exception 'Previous from the finished position would not land on the last cue'; end if;
end $$;

-- 2. A multi-row insert (an import, a group restore) is one change: 4 + 2 cues -> position 7.
do $$ declare x t%rowtype; begin select * into x from t;
  insert into programs (id, sort_order, session_id, name, event_id) select gen_random_uuid(), n, 'kf11-a-' || x.ev, 'A cue ' || n, x.ev from generate_series(5, 6) n;
  if pos(x.ev, 'kf11-a-' || x.ev) <> 7 then raise exception 'finished position after a two-row insert is %, expected 7', pos(x.ev, 'kf11-a-' || x.ev); end if;
end $$;

-- 3. The running session B (on its last cue) is untouched by adding to it; so are the position's other fields.
do $$ declare x t%rowtype; v0 integer; begin select * into x from t; v0 := ver(x.ev);
  insert into programs (id, sort_order, session_id, name, event_id) values (gen_random_uuid(), 4, 'kf11-b-' || x.ev, 'B cue 4', x.ev);
  if pos(x.ev, 'kf11-b-' || x.ev) <> 3 then raise exception 'a running session on its last cue was moved to %', pos(x.ev, 'kf11-b-' || x.ev); end if;
  if ver(x.ev) <> v0 then raise exception 'version moved for a session that is not finished'; end if;
  if (select progress_by_session -> ('kf11-b-' || x.ev) ->> 'startedAt' from live_state where event_id = x.ev) is distinct from '2026-01-01T00:00:00Z' then raise exception 'startedAt of the running session changed'; end if;
end $$;

-- 4. A session with no position (never started, or reset) gets no position from an added cue; another event's finished session is untouched.
do $$ declare x t%rowtype; begin select * into x from t;
  insert into sessions (id, sheet_name, event_name, day_label, session_label, event_id) values ('kf11-c-' || x.ev, 's', 'e', 'Day 1', 'C', x.ev);
  insert into programs (id, sort_order, session_id, name, event_id) values (gen_random_uuid(), 1, 'kf11-c-' || x.ev, 'C cue 1', x.ev);
  if (select progress_by_session ? ('kf11-c-' || x.ev) from live_state where event_id = x.ev) then raise exception 'a session with no position was given one'; end if;
  if pos(x.ev_other, 'kf11-o-' || x.ev_other) <> 4 then raise exception 'another event finished position changed'; end if;
end $$;

-- 5. A stale finished position (more than count + 1, after cues were deleted) is brought to count + 1 by the next added cue, so Previous lands on the last cue.
do $$ declare x t%rowtype; begin select * into x from t;
  delete from programs where event_id = x.ev and session_id = 'kf11-a-' || x.ev and sort_order > 2;           -- 2 cues left; position still 7
  insert into programs (id, sort_order, session_id, name, event_id) values (gen_random_uuid(), 3, 'kf11-a-' || x.ev, 'A cue again', x.ev);
  if pos(x.ev, 'kf11-a-' || x.ev) <> 4 then raise exception 'stale finished position became %, expected 4', pos(x.ev, 'kf11-a-' || x.ev); end if;
end $$;

-- 6. The trigger function cannot be called by a signed-in role.
do $$ begin
  if has_function_privilege('anon', 'public.keep_finished_position_on_cue_insert()', 'execute') or has_function_privilege('authenticated', 'public.keep_finished_position_on_cue_insert()', 'execute') then raise exception 'a client role can execute the trigger function'; end if;
end $$;

rollback;
select 'finished_position_survives_new_cues: ok' as result;
